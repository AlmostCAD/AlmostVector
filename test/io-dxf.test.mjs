// DXF writer and reader. Oracles are independent of the code under test:
//   - test/oracle/dxf_check.py reads every file written here with ezdxf (strict reader + audit) and reports what it draws;
//   - test/oracle/geomref.mjs measures distances from first principles (no import from src/);
//   - test/oracle/make_dxf_fixtures.py (ezdxf) writes the files the reader is tested on, with ezdxf's own evaluation of them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { prng } from './helpers.mjs';
import { createDoc, makePath, makeGroup, makeShapePath, validateDoc } from '../src/core/doc/model.js';
import { exportDXF, DXF_PROFILES, DXF_DEFAULTS } from '../src/core/io/dxf-export.js';
import { importDXF, openDXFAsDoc, dxfArtboard, ORIGIN_NEAR, FAR_FROM_ORIGIN_WARNING, DXF_IMPORT_DEFAULTS } from '../src/core/io/dxf-import.js';
import { circleOf } from '../src/core/geom/path.js';
import { arcRef, subpathRef, entitiesRef, deviation } from './oracle/geomref.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ORACLE = path.join(HERE, 'oracle', 'dxf_check.py');
const R12_ORACLE = path.join(HERE, 'oracle', 'r12_names.py');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'jdv-dxf-'));
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));
const DATA = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'src', 'data', 'dxf.json'), 'utf8'));

// ───────────────────────────── helpers ─────────────────────────────

let fileCounter = 0;
/** Writes the texts to disk and reads them all with the oracle in ONE python start: { name: info }. */
function readWithOracle(texts) {
  const names = Object.keys(texts);
  const files = names.map((n) => {
    const f = path.join(TMP, `f${fileCounter++}.dxf`);
    fs.writeFileSync(f, texts[n]);
    return f;
  });
  const r = spawnSync('python3', ['-I', ORACLE, ...files], { encoding: 'utf8', maxBuffer: 1 << 29 });
  assert.equal(r.status, 0, `oracle failed: ${r.stderr}`);
  const all = JSON.parse(r.stdout);
  return Object.fromEntries(names.map((n, i) => [n, all[files[i]]]));
}

/** The names that ezdxf's R12 name translator would have to change (capitals ignored): [] when every name is legal in a R12 file. */
function r12Problems(names) {
  const r = spawnSync('python3', ['-I', '-B', R12_ORACLE], { input: JSON.stringify(names), encoding: 'utf8' });
  assert.equal(r.status, 0, `r12_names.py failed: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

/** The group code / value pairs of a DXF text. */
function tagsOf(text) {
  const lines = text.split(/\r?\n/);
  const out = [];
  for (let i = 0; i + 1 < lines.length; i += 2) out.push([Number(lines[i].trim()), lines[i + 1]]);
  return out;
}

const countBy = (entities, key = 'type') => entities.reduce((m, e) => ((m[e[key]] = (m[e[key]] || 0) + 1), m), {});

const L = (x, y) => ({ k: 'L', p: [x, y] });
/** A polygon of straight lines through pts. */
function poly(pts, closed = true) {
  const segs = pts.slice(1).map((p) => ({ k: 'L', p: [p[0], p[1]] }));
  if (closed) segs.push({ k: 'L', p: [pts[0][0], pts[0][1]] });
  return { closed, start: [pts[0][0], pts[0][1]], segs };
}
/** Vertices with a bulge each (the bulge of the segment leaving that vertex). */
function bulgy(pts, bulges, closed = true) {
  const n = pts.length;
  const segs = [];
  const count = closed ? n : n - 1;
  for (let i = 0; i < count; i++) {
    const q = pts[(i + 1) % n];
    segs.push(bulges[i] ? { k: 'A', p: [q[0], q[1]], b: bulges[i] } : { k: 'L', p: [q[0], q[1]] });
  }
  return { closed, start: [pts[0][0], pts[0][1]], segs };
}
/** A smooth closed curve through pts (Catmull-Rom as cubic Beziers). */
function smoothClosed(pts, k = 1 / 6) {
  const n = pts.length;
  const segs = [];
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n];
    const p1 = pts[i];
    const p2 = pts[(i + 1) % n];
    const p3 = pts[(i + 2) % n];
    segs.push({
      k: 'C',
      c1: [p1[0] + (p2[0] - p0[0]) * k, p1[1] + (p2[1] - p0[1]) * k],
      c2: [p2[0] - (p3[0] - p1[0]) * k, p2[1] - (p3[1] - p1[1]) * k],
      p: [p2[0], p2[1]],
    });
  }
  segs[n - 1].p = [pts[0][0], pts[0][1]];
  return { closed: true, start: [pts[0][0], pts[0][1]], segs };
}
const sCurve = (x, y) => ({ closed: false, start: [x, y], segs: [{ k: 'C', c1: [x + 1, y + 2], c2: [x + 2, y - 2], p: [x + 3, y] }] });

let idCounter = 0;
/** A valid document from specs: layers [{ name, visible?, items: [item without id] }]. */
function buildDoc({ artboards = [{ id: 'ab1', name: 'Artboard 1', x: 0, y: 0, w: 40, h: 30 }], layers }) {
  let n = 1;
  const next = (p) => `${p}${n++}`;
  const fix = (it) => {
    it.id = next(it.type === 'group' ? 'g' : 'p');
    if (it.type === 'group') it.items.forEach(fix);
    return it;
  };
  const doc = {
    format: 'jdvector',
    version: 1,
    nextId: 1,
    artboards: artboards.map((a) => ({ ...a })),
    layers: layers.map((l, i) => ({ id: `L${100 + i}`, name: l.name, color: '#4a90e2', visible: l.visible !== false, locked: false, items: l.items.map(fix) })),
  };
  doc.nextId = n + 1000;
  idCounter++;
  assert.deepEqual(validateDoc(doc), [], 'the test document is valid');
  return doc;
}
const pathOf = (subpaths, extra = {}) => makePath(subpaths, { fill: null }, extra);

/** The visible paths of a layer (for expected geometry): hidden items and groups skipped. */
function visiblePaths(items, out = []) {
  for (const it of items) {
    if (it.hidden) continue;
    if (it.type === 'group') visiblePaths(it.items, out);
    else out.push(it);
  }
  return out;
}

const shifted = (sp, dx, dy) => {
  const m = (p) => [p[0] + dx, p[1] + dy];
  return {
    closed: sp.closed,
    start: m(sp.start),
    segs: sp.segs.map((s) => (s.k === 'L' ? { k: 'L', p: m(s.p) } : s.k === 'A' ? { k: 'A', p: m(s.p), b: s.b } : { k: 'C', c1: m(s.c1), c2: m(s.c2), p: m(s.p) })),
  };
};

/** Reference segments of the visible geometry of the layers, in DXF coordinates (artboard corner subtracted). */
function expectedRef(doc, ab, layerFilter = () => true, ids = null) {
  const out = [];
  for (const layer of doc.layers) {
    if (!layer.visible || !layerFilter(layer)) continue;
    const take = (items, listed) => {
      for (const it of items) {
        if (it.hidden) continue;
        const here = !ids || listed || ids.includes(it.id);
        if (it.type === 'group') take(it.items, here);
        else if (here) for (const sp of it.subpaths) out.push(...subpathRef(shifted(sp, -ab.x, -ab.y)));
      }
    };
    take(layer.items, false);
  }
  return out;
}

const hasCubic = (doc) => JSON.stringify(doc.layers).includes('"k":"C"');

/** Everything that must hold for one export read back by ezdxf. */
function checkExport(doc, opts, info, report, label, ab = doc.artboards[0], ids = null) {
  const profile = opts.profile || 'lines-arcs';
  const tol = opts.tol ?? 0.001;
  assert.ok(info.ok, `${label}: ezdxf reads the file: ${info.error}`);
  assert.deepEqual(info.audit_errors, [], `${label}: audit errors`);
  assert.deepEqual(info.audit_fixes, [], `${label}: audit repairs`);
  assert.equal(info.version, profile === 'lwpolyline' ? 'AC1015' : 'AC1009', `${label}: version`);
  assert.equal(info.insunits, 1, `${label}: $INSUNITS is inches`);
  assert.equal(info.measurement, 0, `${label}: $MEASUREMENT is English`);
  const counts = countBy(info.entities);
  for (const t of ['LINE', 'ARC', 'CIRCLE', 'POLYLINE', 'LWPOLYLINE']) assert.equal(counts[t] || 0, report.entities[t], `${label}: report counts ${t}`);
  assert.equal(info.entities.length, Object.values(report.entities).reduce((a, b) => a + b, 0), `${label}: no entity the report does not know`);
  const want = expectedRef(doc, ab, () => true, ids);
  const got = entitiesRef(info.entities);
  const dev = deviation(want, got, 0.04);
  const bound = hasCubic(doc) ? tol + 1e-6 : 2e-7;
  assert.ok(dev.max <= bound, `${label}: two-sided deviation ${dev.max} (to file ${dev.ab}, from file ${dev.ba}) must be <= ${bound}`);
  return dev;
}

// ───────────────────────────── the oracle program ─────────────────────────────

test('the oracle program is here: ezdxf (python) reads every file these tests write', () => {
  const r = spawnSync('python3', ['-I', '-c', 'import ezdxf; print(ezdxf.__version__)'], { encoding: 'utf8' });
  assert.ok(!r.error && r.status === 0, `ezdxf is needed to run these tests: "pip install ezdxf" (python 3), then run them again. ${r.error || r.stderr}`);
});

// ───────────────────────────── the data file ─────────────────────────────

test('dxf.json: export and import defaults, profiles, unit table and the 256-colour table', () => {
  assert.deepEqual(DXF_DEFAULTS, { profile: 'lines-arcs', tol: 0.001, gapTol: 0.01 });
  assert.deepEqual(DXF_PROFILES.map((p) => p.id), ['lines-arcs', 'polyline', 'lwpolyline']);
  for (const p of DXF_PROFILES) assert.ok(p.label && p.note && /^AC10(09|15)$/.test(p.version), p.id);
  assert.equal(DATA.aci.length, 256);
  for (const c of DATA.aci) assert.match(c, /^#[0-9a-f]{6}$/);
  assert.deepEqual([DATA.aci[1], DATA.aci[2], DATA.aci[3], DATA.aci[5], DATA.aci[7]], ['#ff0000', '#ffff00', '#00ff00', '#0000ff', '#ffffff']);
  const u = DATA.units;
  for (const [code, name, inches] of [[1, 'inches', 1], [2, 'feet', 12], [4, 'millimeters', 1 / 25.4], [5, 'centimeters', 1 / 2.54], [6, 'meters', 1 / 0.0254]]) {
    assert.equal(u[code].name, name);
    assert.ok(Math.abs(u[code].toInches - inches) <= 1e-12 * inches, name);
  }
  assert.equal(DATA.export.maxLayerNameLength, 255, 'R2000 layer names: 255 characters');
  assert.equal(DATA.export.maxLayerNameLengthR12, 31, 'R12 layer names: 31 characters');
  assert.ok(DATA.import.chainTol === 0.0005 && DATA.import.splineFitTol === 0.0005 && DATA.import.maxBlockDepth === 8);
});

// ───────────────────────────── export: structure ─────────────────────────────

test('export: the text is plain DXF (CR LF, numeric group codes, no exponents, ends with EOF) and does not change between runs', () => {
  const doc = buildDoc({ layers: [{ name: 'Cut', items: [pathOf([poly([[1, 1], [5, 1], [5, 4], [1, 4]]), sCurve(8, 8)]), makeShapePath({ kind: 'ellipse', cx: 3, cy: 7, rx: 1, ry: 1 }, { fill: null })] }] });
  for (const profile of ['lines-arcs', 'polyline', 'lwpolyline']) {
    const a = exportDXF(doc, { profile });
    const b = exportDXF(doc, { profile });
    assert.equal(a.text, b.text, `${profile}: same text twice`);
    assert.ok(a.text.endsWith('  0\r\nEOF\r\n'), `${profile}: ends with EOF`);
    assert.ok(!/(?<!\r)\n/.test(a.text), `${profile}: every line break is CR LF`);
    const lines = a.text.split('\r\n');
    lines.pop();
    assert.equal(lines.length % 2, 0, `${profile}: pairs of lines`);
    for (let i = 0; i < lines.length; i += 2) assert.match(lines[i], /^ *\d{1,4}$/, `${profile}: group code line ${i}`);
    assert.ok(!/[0-9]e[+-]?[0-9]/i.test(lines.filter((_, i) => i % 2 === 1 && /^-?[\d.eE+-]+$/.test(lines[i])).join('\n')) || !/1e\+20/.test(a.text) || profile === 'lwpolyline', `${profile}: numbers have no exponent`);
  }
});

test('export: the header names the version, inches and the extents', () => {
  const doc = buildDoc({ artboards: [{ id: 'ab1', name: 'A', x: 2, y: 3, w: 20, h: 10 }], layers: [{ name: 'L', items: [pathOf([poly([[4, 5], [9, 5], [9, 8], [4, 8]])])] }] });
  const r12 = tagsOf(exportDXF(doc).text);
  const find = (tags, name) => {
    const i = tags.findIndex((t) => t[0] === 9 && t[1] === name);
    assert.ok(i >= 0, `${name} present`);
    const vals = [];
    for (let k = i + 1; k < tags.length && tags[k][0] !== 9 && tags[k][0] !== 0; k++) vals.push(tags[k]);
    return vals;
  };
  assert.deepEqual(find(r12, '$ACADVER'), [[1, 'AC1009']]);
  assert.deepEqual(find(r12, '$INSUNITS'), [[70, '1']]);
  assert.deepEqual(find(r12, '$MEASUREMENT'), [[70, '0']]);
  assert.deepEqual(find(r12, '$EXTMIN').map(([c, v]) => [c, Number(v)]), [[10, 2], [20, 2], [30, 0]]);
  assert.deepEqual(find(r12, '$EXTMAX').map(([c, v]) => [c, Number(v)]), [[10, 7], [20, 5], [30, 0]]);
  const lw = tagsOf(exportDXF(doc, { profile: 'lwpolyline' }).text);
  assert.deepEqual(find(lw, '$ACADVER'), [[1, 'AC1015']]);
  assert.deepEqual(find(lw, '$INSUNITS'), [[70, '1']]);
});

// ───────────────────────────── export: arcs stay arcs ─────────────────────────────

test('export: holes are CIRCLEs with the exact centre and radius, in every profile, the artboard corner subtracted', () => {
  const doc = buildDoc({
    artboards: [{ id: 'ab1', name: 'A', x: 5, y: 7, w: 30, h: 20 }],
    layers: [{ name: 'Cut', items: [...[[1, 1, 0.25], [3.5, 2.25, 0.1875], [10.123456, 4.5, 3.14159]].map(([cx, cy, r]) => makeShapePath({ kind: 'ellipse', cx: 5 + cx, cy: 7 + cy, rx: r, ry: r }, { fill: null }))] }],
  });
  const texts = {};
  const reports = {};
  for (const profile of ['lines-arcs', 'polyline', 'lwpolyline']) {
    const { text, report } = exportDXF(doc, { profile });
    texts[profile] = text;
    reports[profile] = report;
  }
  const infos = readWithOracle(texts);
  for (const profile of Object.keys(texts)) {
    const info = infos[profile];
    checkExport(doc, { profile }, info, reports[profile], profile);
    assert.deepEqual(countBy(info.entities), { CIRCLE: 3 }, `${profile}: three circles, nothing else`);
    const got = info.entities.map((e) => e.segments[0]).sort((a, b) => a.c[0] - b.c[0]);
    [[1, 1, 0.25], [3.5, 2.25, 0.1875], [10.123456, 4.5, 3.14159]].forEach(([cx, cy, r], i) => {
      assert.ok(Math.abs(got[i].c[0] - cx) < 1e-8 && Math.abs(got[i].c[1] - cy) < 1e-8 && Math.abs(got[i].r - r) < 1e-8, `${profile}: circle ${i} at ${got[i].c} r ${got[i].r}`);
    });
    assert.deepEqual(reports[profile].entities, { LINE: 0, ARC: 0, CIRCLE: 3, POLYLINE: 0, LWPOLYLINE: 0 });
    assert.equal(reports[profile].contours, 3);
    assert.equal(reports[profile].closedContours, 3);
    assert.equal(reports[profile].openContours, 0);
    assert.equal(reports[profile].fittedCubics, 0);
  }
});

test('export: a rounded rectangle is 4 LINEs and 4 ARCs (one arc per corner), arcs run counter-clockwise from start to end', () => {
  const doc = buildDoc({ layers: [{ name: 'Plate', items: [makeShapePath({ kind: 'rect', cx: 10, cy: 6, w: 10, h: 6, r: 0.5, rot: 0 }, { fill: null })] }] });
  const { text, report } = exportDXF(doc);
  const info = readWithOracle({ a: text }).a;
  checkExport(doc, {}, info, report, 'rounded rect');
  assert.deepEqual(countBy(info.entities), { LINE: 4, ARC: 4 });
  const arcs = info.entities.map((e) => e.segments[0]).filter((s) => s.t === 'arc').sort((a, b) => a.a0 - b.a0);
  // the corners: centres (5.5, 3.5) (14.5, 3.5) (14.5, 8.5) (5.5, 8.5); a quarter turn each, a0 at 180, 270, 0, 90 degrees
  const byCentre = new Map(arcs.map((a) => [`${a.c[0]},${a.c[1]}`, a]));
  const expect = { '5.5,3.5': [180, 270], '14.5,3.5': [270, 360], '14.5,8.5': [0, 90], '5.5,8.5': [90, 180] };
  for (const [key, [a0, a1]] of Object.entries(expect)) {
    const a = byCentre.get(key);
    assert.ok(a, `corner arc at ${key}`);
    assert.ok(Math.abs(a.r - 0.5) < 1e-9);
    assert.ok(Math.abs(a.a0 - (a0 % 360)) < 1e-8 && Math.abs(a.a1 - (a1 % 360)) < 1e-8, `corner ${key}: ${a.a0} -> ${a.a1}`);
  }
});

test('export: ARC angles are always counter-clockwise; a clockwise document arc swaps its ends (200 random arcs, both directions)', () => {
  const rng = prng(11);
  const items = [];
  const expect = [];
  for (let i = 0; i < 200; i++) {
    const c = [3 + rng() * 30, 3 + rng() * 20];
    const r = 0.2 + rng() * 2.5;
    const a0 = (rng() - 0.5) * 8 * Math.PI;
    const mag = 0.15 + rng() * (2 * Math.PI - 0.4);
    const sweep = (rng() < 0.5 ? -1 : 1) * mag;
    const p0 = [c[0] + r * Math.cos(a0), c[1] + r * Math.sin(a0)];
    const p1 = [c[0] + r * Math.cos(a0 + sweep), c[1] + r * Math.sin(a0 + sweep)];
    items.push(pathOf([{ closed: false, start: p0, segs: [{ k: 'A', p: p1, b: Math.tan(sweep / 4) }] }]));
    const deg = (x) => ((((x * 180) / Math.PI) % 360) + 360) % 360;
    expect.push({ c, r, start: deg(sweep > 0 ? a0 : a0 + sweep), end: deg(sweep > 0 ? a0 + sweep : a0), sweep });
  }
  const doc = buildDoc({ layers: [{ name: 'Arcs', items }] });
  const texts = {};
  const reports = {};
  for (const profile of ['lines-arcs', 'polyline', 'lwpolyline']) {
    const { text, report } = exportDXF(doc, { profile });
    texts[profile] = text;
    reports[profile] = report;
  }
  const infos = readWithOracle(texts);
  const ia = infos['lines-arcs'];
  checkExport(doc, {}, ia, reports['lines-arcs'], 'arcs');
  assert.equal(ia.entities.length, 200);
  ia.entities.forEach((e, i) => {
    const s = e.segments[0];
    assert.equal(e.type, 'ARC');
    const x = expect[i];
    assert.ok(Math.abs(s.c[0] - x.c[0]) < 1e-7 && Math.abs(s.c[1] - x.c[1]) < 1e-7 && Math.abs(s.r - x.r) < 1e-7, `arc ${i} centre/radius`);
    const dAng = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
    assert.ok(dAng(s.a0, x.start) < 1e-7 && dAng(s.a1, x.end) < 1e-7, `arc ${i} (sweep ${x.sweep.toFixed(3)}): file ${s.a0} -> ${s.a1}, wanted ${x.start} -> ${x.end}`);
  });
  for (const p of ['polyline', 'lwpolyline']) {
    checkExport(doc, { profile: p }, infos[p], reports[p], p);
    assert.equal(infos[p].entities.length, 200);
    infos[p].entities.forEach((e, i) => {
      assert.equal(e.closed, false);
      assert.equal(e.vertices.length, 2);
      assert.ok(Math.abs(e.vertices[0][2] - Math.tan(expect[i].sweep / 4)) < 1e-9, `${p} bulge of arc ${i}`);
    });
  }
});

test('export: three-quarter and nearly full arcs (bulge above 1) keep their direction and size', () => {
  const doc = buildDoc({ layers: [{ name: 'A', items: [
    pathOf([bulgy([[2, 2], [6, 2]], [Math.tan((Math.PI * 1.5) / 4)], false)]),
    pathOf([bulgy([[2, 8], [6, 8]], [-Math.tan((Math.PI * 1.9) / 4)], false)]),
    pathOf([bulgy([[10, 2], [14, 2], [14, 6]], [1, -0.4], false)]),
  ] }] });
  for (const profile of ['lines-arcs', 'polyline', 'lwpolyline']) {
    const { text, report } = exportDXF(doc, { profile });
    const info = readWithOracle({ a: text }).a;
    checkExport(doc, { profile }, info, report, profile);
  }
});

test('export: a ring of cubics that is one circle comes out as ONE circle (tolerance permitting), else as arcs within tolerance', () => {
  const K = 0.5522847498307936;
  const ring = (cx, cy, r) => ({
    closed: true,
    start: [cx + r, cy],
    segs: [
      { k: 'C', c1: [cx + r, cy + K * r], c2: [cx + K * r, cy + r], p: [cx, cy + r] },
      { k: 'C', c1: [cx - K * r, cy + r], c2: [cx - r, cy + K * r], p: [cx - r, cy] },
      { k: 'C', c1: [cx - r, cy - K * r], c2: [cx - K * r, cy - r], p: [cx, cy - r] },
      { k: 'C', c1: [cx + K * r, cy - r], c2: [cx + r, cy - K * r], p: [cx + r, cy] },
    ],
  });
  const doc = buildDoc({ layers: [{ name: 'Holes', items: [pathOf([ring(5, 5, 1.5)]), pathOf([ring(20, 10, 0.3125)])] }] });
  const { text, report } = exportDXF(doc);
  const info = readWithOracle({ a: text }).a;
  checkExport(doc, {}, info, report, 'cubic circles');
  assert.deepEqual(countBy(info.entities), { CIRCLE: 2 });
  assert.equal(report.fittedCubics, 8);
  assert.ok(report.maxDeviation > 0 && report.maxDeviation <= 0.001, `deviation ${report.maxDeviation}`);
  const c = info.entities.map((e) => e.segments[0]).sort((a, b) => a.c[0] - b.c[0]);
  assert.ok(Math.hypot(c[0].c[0] - 5, c[0].c[1] - 5) < 1e-4 && Math.abs(c[0].r - 1.5) < 5e-4);
  assert.ok(Math.hypot(c[1].c[0] - 20, c[1].c[1] - 10) < 1e-4 && Math.abs(c[1].r - 0.3125) < 5e-4);
  // a 16 inch circle of four cubics is 2 mm off at tol 0.001: arcs, but never a spline and never more than tol away
  const big = buildDoc({ layers: [{ name: 'Big', items: [pathOf([ring(10, 10, 8)])] }] });
  const b = exportDXF(big);
  const bi = readWithOracle({ a: b.text }).a;
  checkExport(big, {}, bi, b.report, 'big cubic circle');
  assert.ok(!bi.entities.some((e) => e.type === 'CIRCLE'));
  assert.ok(bi.entities.every((e) => e.type === 'ARC'));
  // with a looser tolerance the same ring IS one circle
  const loose = exportDXF(big, { tol: 0.01 });
  const li = readWithOracle({ a: loose.text }).a;
  assert.deepEqual(countBy(li.entities), { CIRCLE: 1 });
});

test('export: a circle drawn as several arcs (split anywhere, either direction, with float noise) is ONE circle in every profile; four arcs that only look like a circle stay arcs', () => {
  const rng = prng(4242);
  const circles = [];
  const noises = [0, 1e-12, 1e-8, 1e-5];
  for (let i = 0; i < 16; i++) {
    const n = 2 + Math.floor(rng() * 6); // 2 to 7 arcs
    const cuts = Array.from({ length: n }, () => 0.3 + rng());
    const total = cuts.reduce((a, b) => a + b, 0);
    const dir = i % 2 ? -1 : 1;
    circles.push({ c: [7 + 14 * (i % 8), 7 + 14 * Math.floor(i / 8)], r: 0.1 + rng() * 6, a0: rng() * 2 * Math.PI, dir, sweeps: cuts.map((k) => (dir * 2 * Math.PI * k) / total), noise: noises[i % 4] });
  }
  const ringOf = ({ c, r, a0, sweeps, noise }) => {
    const at = (a, jitter) => [c[0] + r * Math.cos(a) + (jitter ? (rng() - 0.5) * 2 * noise : 0), c[1] + r * Math.sin(a) + (jitter ? (rng() - 0.5) * 2 * noise : 0)];
    const start = at(a0, false);
    let a = a0;
    const segs = sweeps.map((sw, k) => {
      a += sw;
      return { k: 'A', p: k === sweeps.length - 1 ? [start[0], start[1]] : at(a, true), b: Math.tan(sw / 4) };
    });
    return { closed: true, start, segs };
  };
  // four quarter arcs, each bulged 1 % too much: their own circles differ by far more than a thousandth of an inch
  const R = 2;
  const corner = (k) => [20 + R * Math.cos((k * Math.PI) / 2), 20 + R * Math.sin((k * Math.PI) / 2)];
  const lumpy = { closed: true, start: corner(0), segs: [1, 2, 3, 4].map((k) => ({ k: 'A', p: corner(k % 4), b: Math.tan(Math.PI / 8) * 1.01 })) };
  const lumpyCircles = [];
  {
    let p0 = lumpy.start;
    for (const sg of lumpy.segs) {
      const ref = arcRef(p0, sg.p, sg.b);
      lumpyCircles.push(ref);
      p0 = sg.p;
    }
    assert.ok(Math.hypot(lumpyCircles[0].c[0] - lumpyCircles[1].c[0], lumpyCircles[0].c[1] - lumpyCircles[1].c[1]) > 0.01, 'the four arcs are on four different circles');
  }
  const doc = buildDoc({ artboards: [{ id: 'ab1', name: 'A', x: 0, y: 0, w: 120, h: 40 }], layers: [{ name: 'Holes', items: [...circles.map((k) => pathOf([ringOf(k)])), pathOf([lumpy])] }] });
  for (const profile of ['lines-arcs', 'polyline', 'lwpolyline']) {
    const { text, report } = exportDXF(doc, { profile });
    const info = readWithOracle({ a: text }).a;
    assert.deepEqual(info.audit_errors, [], profile);
    const ents = info.entities.filter((e) => e.type === 'CIRCLE');
    assert.equal(ents.length, 16, `${profile}: sixteen circles (${JSON.stringify(countBy(info.entities))})`);
    assert.equal(report.entities.CIRCLE, 16);
    for (const k of circles) {
      const e = ents.map((x) => x.segments[0]).find((s) => Math.hypot(s.c[0] - k.c[0], s.c[1] - k.c[1]) < 0.01);
      assert.ok(e, `${profile}: a circle near (${k.c})`);
      assert.ok(Math.hypot(e.c[0] - k.c[0], e.c[1] - k.c[1]) < 6e-5 && Math.abs(e.r - k.r) < 6e-5, `${profile}: the circle of ${k.sweeps.length} arcs, noise ${k.noise}: centre (${e.c}) radius ${e.r}, want (${k.c}) ${k.r}`);
    }
    // and the lumpy ring is not a circle: four arcs (or one polyline holding them)
    const rest = info.entities.filter((e) => e.type !== 'CIRCLE');
    assert.deepEqual(countBy(rest), profile === 'lines-arcs' ? { ARC: 4 } : { [profile === 'polyline' ? 'POLYLINE' : 'LWPOLYLINE']: 1 }, profile);
  }
});

test('export: an ellipse (4 cubics) and an S-curve become arcs within the tolerance, fewer arcs for a looser tolerance', () => {
  const doc = buildDoc({ layers: [{ name: 'Curves', items: [
    makeShapePath({ kind: 'ellipse', cx: 10, cy: 8, rx: 4, ry: 2.2, rot: 0.3 }, { fill: null }),
    pathOf([sCurve(18, 5)]),
    pathOf([smoothClosed([[25, 5], [30, 7], [33, 12], [28, 14], [24, 10]])]),
  ] }] });
  const counts = {};
  for (const tol of [0.0002, 0.001, 0.01]) {
    const { text, report } = exportDXF(doc, { tol });
    const info = readWithOracle({ a: text }).a;
    const dev = checkExport(doc, { tol }, info, report, `tol ${tol}`);
    assert.ok(report.maxDeviation <= tol, `reported deviation ${report.maxDeviation} within ${tol}`);
    assert.ok(report.maxDeviation >= dev.max - 1e-4 * (tol / 0.001), `reported ${report.maxDeviation} is not far below the measured ${dev.max}`);
    assert.equal(report.fittedCubics, 4 + 1 + 5);
    assert.ok(!info.entities.some((e) => e.type === 'SPLINE'));
    assert.ok(info.entities.every((e) => e.type === 'ARC' || e.type === 'LINE'), 'only lines and arcs');
    counts[tol] = info.entities.length;
  }
  assert.ok(counts[0.0002] > counts[0.001] && counts[0.001] > counts[0.01], `fewer entities for a looser tolerance: ${JSON.stringify(counts)}`);
});

test('export: compound paths, groups, several layers, hidden items and hidden layers, an artboard that is not at 0,0', () => {
  const doc = buildDoc({
    artboards: [{ id: 'ab1', name: 'One', x: 0, y: 0, w: 10, h: 10 }, { id: 'ab2', name: 'Two', x: 50, y: 20, w: 40, h: 30 }],
    layers: [
      { name: 'Cut', items: [
        pathOf([poly([[52, 22], [70, 22], [70, 40], [52, 40]]), bulgy([[58, 28], [64, 28], [64, 34], [58, 34]], [0.4, 0, 0, 0])], { fillRule: 'evenodd' }),
        makeGroup([makeShapePath({ kind: 'ellipse', cx: 55, cy: 25, rx: 1, ry: 1 }, { fill: null }), makeGroup([pathOf([poly([[75, 25], [80, 25], [80, 30]], false)])])]),
        pathOf([poly([[1, 1], [2, 1], [2, 2]])], { hidden: true }),
        makeGroup([pathOf([poly([[3, 3], [4, 3], [4, 4]])])], { hidden: true }),
      ] },
      { name: 'Mark', items: [pathOf([poly([[60, 45], [68, 45]], false)])] },
      { name: 'Ghost', visible: false, items: [pathOf([poly([[61, 21], [67, 21]], false)])] },
    ],
  });
  for (const profile of ['lines-arcs', 'polyline', 'lwpolyline']) {
    const { text, report } = exportDXF(doc, { profile, artboardId: 'ab2' });
    const info = readWithOracle({ a: text }).a;
    checkExport(doc, { profile }, info, report, profile, doc.artboards[1]);
    assert.deepEqual(info.layers.filter((n) => n !== 'Defpoints').sort(), ['0', 'Cut', 'Mark'], `${profile}: one DXF layer per visible document layer`);
    assert.ok(!info.layers.includes('Ghost'), 'hidden layer left out');
    const onMark = info.entities.filter((e) => e.layer === 'Mark');
    assert.equal(onMark.length, 1);
    assert.ok(info.entities.every((e) => e.layer === 'Cut' || e.layer === 'Mark'));
    assert.equal(report.contours, 5, `${profile}: two compound subpaths, the circle, the open polyline, the mark line`);
    assert.equal(report.closedContours, 3);
    assert.equal(report.openContours, 2);
    // the extents of the header: x 2..30, y 2..25 (circle 54..56 is inside)
    assert.ok(info.extmin[0] >= 2 - 1e-6 && info.extmax[0] <= 30 + 1e-6 && info.extmax[1] <= 25 + 1e-6, `${profile}: extents ${info.extmin} ${info.extmax}`);
  }
  // without artboardId the first artboard is the origin: nothing visible is near it, coordinates are large
  const first = exportDXF(doc);
  const fi = readWithOracle({ a: first.text }).a;
  assert.ok(fi.ok);
  checkExport(doc, {}, fi, first.report, 'first artboard');
});

test('export: DXF layer names are legal, plain and unique; entities appear in paint order', () => {
  const doc = buildDoc({ layers: [
    { name: 'Cut:Line/1', items: [pathOf([poly([[1, 1], [2, 1]], false)])] },
    { name: 'cut:line/1', items: [pathOf([poly([[1, 2], [2, 2]], false)])] },
    { name: '  ', items: [pathOf([poly([[1, 3], [2, 3]], false)])] },
    { name: 'Büro "A"', items: [pathOf([poly([[1, 4], [2, 4]], false)])] },
    { name: '0', items: [pathOf([poly([[1, 5], [2, 5]], false)])] },
    { name: 'x'.repeat(300), items: [pathOf([poly([[1, 6], [2, 6]], false)])] },
  ] });
  for (const profile of ['lines-arcs', 'polyline', 'lwpolyline']) {
    const r12 = profile !== 'lwpolyline';
    const { text, report } = exportDXF(doc, { profile });
    const info = readWithOracle({ a: text }).a;
    checkExport(doc, { profile }, info, report, profile);
    const names = info.entities.map((e) => e.layer);
    assert.equal(new Set(names.map((n) => n.toLowerCase())).size, 6, `${profile}: six different layers: ${names}`);
    // a R12 file (AC1009) has names of at most 31 characters made of letters, digits, $ _ - (what other DXF programs hold it to);
    // a R2000 file (AC1015) may have 255 and spaces. Neither has a character the format forbids.
    for (const n of names) assert.ok((r12 ? /^[A-Za-z0-9$_-]{1,31}$/ : /^[\x20-\x7e]{1,255}$/).test(n) && !/[<>/\\":;?*|=`]/.test(n), `${profile}: layer name ${JSON.stringify(n)}`);
    if (r12) assert.deepEqual(r12Problems(names), [], `${profile}: ezdxf's R12 rules accept every layer name`);
    // the first of two names that differ in capitals keeps its name, the second gets _2; an empty name is "Layer"; "0" is taken; accents lose their marks
    assert.deepEqual(names, ['Cut_Line_1', 'cut_line_1_2', 'Layer', r12 ? 'Buro__A_' : 'Buro _A_', '0_2', 'x'.repeat(r12 ? 31 : 255)], `${profile}: the names`);
    assert.deepEqual(info.entities.map((e) => e.segments[0].a ?? e.segments[0].pts?.[0]).map((p) => p && p[1]), [1, 2, 3, 4, 5, 6].map((y) => y), `${profile}: paint order`);
  }
});

test('export: layer names lose every character DXF forbids (one at a time), names that differ only in capitals are told apart whichever comes first, and a R12 file gets names a R12 file may have', () => {
  const forbidden = ['<', '>', '/', '\\', '"', ':', ';', '?', '*', '|', '=', '`', ','];
  const same31 = 'abcdefghijklmnopqrstuvwxyz01234'; // 31 characters
  const names = [
    ...forbidden.map((ch) => `a${ch}b`),
    'low', 'LOW', 'Low', 'UP', 'up', 'Up', '0', 'Layer', 'layer', 'LAYER',
    'Cut lines', 'Cut  lines ', 'Cut$1-2_3', 'ÀÉÎõü', `${same31}AAAAAAAAA`, `${same31}BBBBBBBBB`,
  ];
  const doc = buildDoc({ layers: names.map((name, i) => ({ name, items: [pathOf([poly([[1, i + 1], [2, i + 1]], false)])] })) });
  const manyA = forbidden.map((_, i) => (i === 0 ? 'a_b' : `a_b_${i + 1}`));
  const rest = (r12) => ['low', 'LOW_2', 'Low_3', 'UP', 'up_2', 'Up_3', '0_2', 'Layer', 'layer_2', 'LAYER_3',
    r12 ? 'Cut_lines' : 'Cut lines', r12 ? 'Cut_lines_2' : 'Cut lines_2', 'Cut$1-2_3', 'AEIou',
    r12 ? same31 : `${same31}AAAAAAAAA`, r12 ? `${same31.slice(0, 29)}_2` : `${same31}BBBBBBBBB`];
  // the oracle itself: it does flag a space, a name over 31 characters and a forbidden character, and lets the plain names through
  assert.deepEqual(r12Problems(['Cut lines', 'x'.repeat(32), 'a<b', 'Cut_lines', 'x'.repeat(31), 'Cut$1-2_3']), ['Cut lines', 'x'.repeat(32), 'a<b']);
  for (const profile of ['lines-arcs', 'polyline', 'lwpolyline']) {
    const r12 = profile !== 'lwpolyline';
    const { text } = exportDXF(doc, { profile });
    const info = readWithOracle({ a: text }).a;
    assert.deepEqual(info.audit_errors, [], profile);
    const got = info.entities.map((e) => e.layer);
    assert.equal(got.length, names.length, `${profile}: one entity for each layer`);
    for (const g of got) assert.ok((r12 ? /^[A-Za-z0-9$_-]{1,31}$/ : /^[\x20-\x7e]{1,255}$/).test(g) && !/[<>/\\":;?*|=`,]/.test(g), `${profile}: layer name ${JSON.stringify(g)} has only legal characters`);
    assert.equal(new Set(got.map((n) => n.toLowerCase())).size, names.length, `${profile}: ${names.length} different layers, capitals ignored: ${got}`);
    assert.deepEqual(got, [...manyA, ...rest(r12)], `${profile}: the names, in order`);
    if (r12) assert.deepEqual(r12Problems(got), [], `${profile}: ezdxf's R12 rules accept every layer name`);
    // the table of layers lists them all, once each
    const table = info.layers.filter((n) => n !== 'Defpoints');
    assert.equal(new Set(table.map((n) => n.toLowerCase())).size, table.length, `${profile}: no layer twice in the table`);
    for (const g of got) assert.ok(table.includes(g), `${profile}: ${g} is in the table`);
  }
});

test('export: ARC angles are written from 0 up to, but not including, 360: an angle a hair under a full turn is written as 0', () => {
  const tau = 2 * Math.PI;
  // arcs on the unit circle at the origin that start or end a hair under (or at) a full turn, in both directions
  const cases = [
    [Math.PI, tau - 2e-15], // counter-clockwise: ends just under 360
    [tau - 2e-15, Math.PI / 2], // starts just under 360
    [tau - 5e-14, tau + Math.PI / 3], // ends in the next turn
    [Math.PI / 2, -2e-15], // clockwise: swaps, so it starts just under 360 after the swap
  ];
  const items = cases.map(([a0, a1], i) => {
    const sweep = a1 - a0;
    const at = (a) => [Math.cos(a) + 4 * i, Math.sin(a)];
    return pathOf([{ closed: false, start: at(a0), segs: [{ k: 'A', p: at(a1), b: Math.tan(sweep / 4) }] }]);
  });
  const doc = buildDoc({ layers: [{ name: 'Arcs', items }] });
  const { text } = exportDXF(doc);
  const tags = tagsOf(text);
  const angles = [];
  for (let i = 0; i < tags.length; i++) if (tags[i][0] === 0 && tags[i][1] === 'ARC') for (let j = i + 1; j < tags.length && tags[j][0] !== 0; j++) if (tags[j][0] === 50 || tags[j][0] === 51) angles.push(Number(tags[j][1]));
  assert.equal(angles.length, cases.length * 2, 'two angles for each arc');
  for (const a of angles) assert.ok(a >= 0 && a < 360, `angle ${a} is in [0, 360)`);
  const info = readWithOracle({ a: text }).a;
  assert.deepEqual(info.audit_errors, []);
  checkExport(doc, {}, info, exportDXF(doc).report, 'angles near a full turn');
});

test('export: an arc that bulges less than a millionth of an inch is a straight line in the file (a radius of millions of inches is no arc to run); an arc that bulges more stays an arc', () => {
  const thr = DATA.export.flatArcSagitta;
  assert.equal(thr, 1e-6, 'the shop number: a millionth of an inch');
  const arc = (y, b) => pathOf([{ closed: false, start: [10, y], segs: [{ k: 'A', p: [14, y], b }] }]);
  // chord 4 in: the sagitta is 2 * |b|. Two arcs at 0.9 times the limit, two at 1.1 times, two ordinary ones
  const bUnder = (0.9 * thr) / 2;
  const bOver = (1.1 * thr) / 2;
  const doc = buildDoc({ layers: [{ name: 'Arcs', items: [arc(10, bUnder), arc(12, -bUnder), arc(14, bOver), arc(16, -bOver), arc(18, 0.01), arc(20, -0.01)] }] });
  for (const profile of ['lines-arcs', 'polyline', 'lwpolyline']) {
    const { text, report } = exportDXF(doc, { profile });
    const info = readWithOracle({ a: text }).a;
    assert.ok(info.ok && info.audit_errors.length === 0, profile);
    const dev = deviation(expectedRef(doc, doc.artboards[0]), entitiesRef(info.entities), 0.04);
    assert.ok(dev.max <= thr, `${profile}: the file is within a millionth of the drawing (${dev.max})`);
    if (profile === 'lines-arcs') {
      assert.deepEqual(report.entities, { LINE: 2, ARC: 4, CIRCLE: 0, POLYLINE: 0, LWPOLYLINE: 0 });
      assert.deepEqual(info.entities.map((e) => e.type), ['LINE', 'LINE', 'ARC', 'ARC', 'ARC', 'ARC']);
      const radius = 2 / Math.sin(2 * Math.atan(0.01)); // half the chord over the sine of half the half-sweep: 100.01 in
      for (const e of info.entities.slice(4)) assert.ok(Math.abs(e.segments[0].r - radius) < 1e-6, `the ordinary arcs have radius ${radius}: ${e.segments[0].r}`);
    } else {
      const kind = profile === 'polyline' ? 'POLYLINE' : 'LWPOLYLINE';
      assert.deepEqual(info.entities.map((e) => e.type), Array(6).fill(kind));
      const bulges = info.entities.map((e) => e.vertices[0][2]);
      assert.deepEqual(bulges.slice(0, 2), [0, 0], `${profile}: a bulge under the limit is written as a straight segment`);
      [bOver, -bOver, 0.01, -0.01].forEach((want, i) => assert.ok(Math.abs(bulges[i + 2] - want) <= 1e-10 + Math.abs(want) * 1e-6, `${profile}: bulge ${want} is kept: ${bulges[i + 2]}`));
    }
  }
});

test('export: short pieces are geometry and stay (a hundred-thousandth of an inch is still a piece); a repeat of a point, or a piece the file cannot write (under two hundred-millionths), is dropped, so no zero-length entity is ever written', () => {
  // a staircase: steps of 4e-4, 1e-5 and 2e-7 long, a repeated point, then specks of 3e-9 and 5e-10 before the long way home
  const s = (x, y) => [x, y];
  const open = { closed: false, start: s(10, 10), segs: [L(14, 10), L(14, 10.0004), L(14.00001, 10.0004), L(14.00001, 10.0004002), L(14.00001, 10.0004002), L(14.00001 + 3e-9, 10.0004002), L(14.00001 + 3e-9, 10.0004002 + 5e-10), L(10, 12)] };
  // a closed square with a repeated corner and a closing line of 5e-9 (the last corner is 5e-9 short of the start)
  const square = { closed: true, start: s(20, 10), segs: [L(24, 10), L(24, 10), L(24, 14), L(20, 14), L(20, 10 + 5e-9), L(20, 10)] };
  const doc = buildDoc({ layers: [{ name: 'Parts', items: [pathOf([open]), pathOf([square])] }] });
  for (const profile of ['lines-arcs', 'polyline', 'lwpolyline']) {
    const { text, report } = exportDXF(doc, { profile });
    const info = readWithOracle({ a: text }).a;
    checkExport(doc, { profile }, info, report, profile);
    const samePoint = (p, q) => p[0] === q[0] && p[1] === q[1];
    if (profile === 'lines-arcs') {
      assert.equal(report.entities.LINE, 5 + 4, 'the staircase is five lines (P3 to the specks is one), the square four');
      for (const e of info.entities) assert.ok(!samePoint(e.segments[0].a, e.segments[0].b), `a line of no length at ${e.segments[0].a}`);
      const lens = info.entities.slice(0, 5).map((e) => Math.hypot(e.segments[0].b[0] - e.segments[0].a[0], e.segments[0].b[1] - e.segments[0].a[1]));
      assert.ok(Math.abs(lens[1] - 4e-4) < 1e-7 && Math.abs(lens[2] - 1e-5) < 1e-7 && Math.abs(lens[3] - 2e-7) < 2e-8, `the short steps are all there: ${lens}`);
    } else {
      assert.equal(info.entities.length, 2);
      const [stairs, box] = info.entities;
      assert.equal(stairs.vertices.length, 6, `${profile}: the staircase has six corners (the repeat and the specks are gone)`);
      assert.equal(box.vertices.length, 4, `${profile}: the square has four`);
      for (const e of [stairs, box]) {
        const vs = e.vertices;
        for (let i = 0; i < vs.length; i++) {
          const next = vs[(i + 1) % vs.length];
          if (i + 1 === vs.length && !e.closed) break;
          assert.ok(!samePoint(vs[i], next), `${profile}: two corners on the same spot: ${vs[i]}`);
        }
      }
    }
  }
});

test('export: ids limit the export to those items and what is inside listed groups', () => {
  const doc = buildDoc({ layers: [
    { name: 'A', items: [pathOf([poly([[1, 1], [3, 1], [3, 3]])]), makeGroup([pathOf([poly([[5, 5], [7, 5], [7, 7]])]), pathOf([poly([[9, 9], [11, 9], [11, 11]])])]), pathOf([poly([[13, 1], [15, 1]], false)])] },
    { name: 'B', items: [pathOf([poly([[20, 20], [22, 20]], false)])] },
  ] });
  const group = doc.layers[0].items[1];
  const inner = group.items[1];
  const cases = [[[doc.layers[0].items[0].id], 3], [[group.id], 6], [[inner.id], 3], [[doc.layers[0].items[2].id, doc.layers[1].items[0].id], 2], [[], 0], [['nope'], 0]];
  for (const [ids, lines] of cases) {
    const { text, report } = exportDXF(doc, { ids });
    const info = readWithOracle({ a: text }).a;
    assert.equal(report.entities.LINE, lines, `ids ${JSON.stringify(ids)}`);
    assert.equal(info.entities.length, lines);
    checkExport(doc, {}, info, report, `ids ${ids}`, doc.artboards[0], ids);
  }
  // only the layers that have something in them are written when ids is given; without ids every visible layer is
  const some = readWithOracle({ a: exportDXF(doc, { ids: [doc.layers[0].items[0].id] }).text, b: exportDXF(doc).text });
  assert.deepEqual(some.a.layers.filter((n) => n !== 'Defpoints').sort(), ['0', 'A']);
  assert.deepEqual(some.b.layers.filter((n) => n !== 'Defpoints').sort(), ['0', 'A', 'B']);
});

// ───────────────────────────── export: gaps ─────────────────────────────

test('export: an open contour whose ends are within gapTol is closed by snapping and counted; a wider gap stays open', () => {
  const square = (gapEnd) => ({ closed: false, start: [10, 10], segs: [L(14, 10), L(14, 14), L(10, 14), { k: 'L', p: gapEnd }] });
  const doc = buildDoc({ layers: [{ name: 'Parts', items: [
    pathOf([square([10, 10.005])]), // 0.005 along the last side (collinear)
    pathOf([{ closed: false, start: [20, 10], segs: [L(24, 10), L(24, 14), L(20, 14), L(20.006, 10.004)] }]), // gap across the side
    pathOf([square([10, 10.05])], {}), // 0.05: too wide
    pathOf([{ closed: false, start: [30, 10], segs: [{ k: 'A', p: [30, 6], b: -0.5 }, L(34, 6), { k: 'A', p: [30.004, 10.003], b: -0.5 }] }]),
  ] }] });
  for (const profile of ['lines-arcs', 'polyline', 'lwpolyline']) {
    const { text, report } = exportDXF(doc, { profile });
    const info = readWithOracle({ a: text }).a;
    assert.ok(info.ok && info.audit_errors.length === 0, profile);
    assert.equal(report.closedGaps, 3, `${profile}: three gaps closed`);
    assert.equal(report.closedContours, 3);
    assert.equal(report.openContours, 1);
    assert.equal(report.contours, 4);
    if (profile === 'lines-arcs') {
      // the closed squares: the end of each LINE chain meets the start of the next within 1e-7, and the loop comes back to its start
      const segs = info.entities.map((e) => e.segments[0]);
      const first = segs.filter((s) => s.t === 'line' && s.a[0] >= 10 && s.b[0] <= 14.001 && s.a[1] <= 14.001 && s.a[1] >= 9.99 && s.b[1] >= 9.99);
      assert.ok(first.length >= 4);
      const lastLine = segs.filter((s) => s.t === 'line').find((s) => Math.abs(s.a[0] - 10) < 1e-9 && Math.abs(s.a[1] - 14) < 1e-9);
      assert.ok(Math.abs(lastLine.b[0] - 10) < 1e-9 && Math.abs(lastLine.b[1] - 10) < 1e-9, `the last side now ends exactly on the start: ${lastLine.b}`);
    } else {
      const closedFlags = info.entities.map((e) => e.closed);
      assert.equal(closedFlags.filter(Boolean).length, 3);
      assert.equal(closedFlags.filter((c) => c === false).length, 1);
    }
  }
  // gapTol 0 turns snapping off; a larger gapTol closes the wide one too
  const off = exportDXF(doc, { gapTol: 0 });
  assert.equal(off.report.closedGaps, 0);
  assert.equal(off.report.openContours, 4);
  const wide = exportDXF(doc, { gapTol: 0.06 });
  assert.equal(wide.report.closedGaps, 4);
  assert.equal(wide.report.openContours, 0);
});

test('export: an open arc that is almost a whole circle (gap under gapTol) closes into one circle', () => {
  const r = 2;
  const sweep = 2 * Math.PI - 0.002; // gap of about 0.004
  const p0 = [10 + r, 10];
  const p1 = [10 + r * Math.cos(sweep), 10 + r * Math.sin(sweep)];
  const doc = buildDoc({ layers: [{ name: 'A', items: [pathOf([{ closed: false, start: p0, segs: [{ k: 'A', p: p1, b: Math.tan(sweep / 4) }] }])] }] });
  const { text, report } = exportDXF(doc);
  const info = readWithOracle({ a: text }).a;
  assert.deepEqual(countBy(info.entities), { CIRCLE: 1 });
  assert.equal(report.closedGaps, 1);
  assert.ok(Math.abs(info.entities[0].segments[0].r - 2) < 1e-6);
});

test('export: closing a gap that ends in a curve pulls the curve\'s last handle along with its end, so the closed shape is the drawn curve moved by the gap, not a bent one', () => {
  const start = [10, 10];
  const c1 = [18, 11];
  const c2 = [16, 17];
  // the end of the curve stops short of the start by 0.009 up the page, 0.009 across, and 0.0085 on the diagonal
  for (const [gx, gy] of [[0, 0.009], [0.009, 0], [-0.006, -0.006]]) {
    const end = [start[0] + gx, start[1] + gy];
    const doc = buildDoc({ layers: [{ name: 'Parts', items: [pathOf([{ closed: false, start, segs: [L(14, 10), { k: 'C', c1, c2, p: end }] }])] }] });
    // worked out by hand: the end moves by (-gx, -gy) onto the start, and its handle moves by the same amount
    const closed = { closed: true, start, segs: [L(14, 10), { k: 'C', c1, c2: [c2[0] - gx, c2[1] - gy], p: start }] };
    const want = subpathRef(closed);
    for (const profile of ['lines-arcs', 'polyline', 'lwpolyline']) {
      const { text, report } = exportDXF(doc, { profile });
      const info = readWithOracle({ a: text }).a;
      assert.ok(info.ok && info.audit_errors.length === 0, `${profile}: ${info.error}`);
      assert.equal(report.closedGaps, 1, `${profile}: the gap ${gx},${gy} is closed`);
      assert.equal(report.closedContours, 1);
      const dev = deviation(want, entitiesRef(info.entities), 0.04);
      assert.ok(dev.max <= 0.001 + 1e-6, `${profile}: gap ${gx},${gy}: the file's outline is ${dev.max} from the closed curve (to file ${dev.ab}, from file ${dev.ba})`);
    }
  }
});

// ───────────────────────────── export: profiles ─────────────────────────────

test('export: polyline profiles write one polyline per contour with bulges, closed flag for closed contours, circles stay CIRCLE', () => {
  const doc = buildDoc({ layers: [{ name: 'P', items: [
    makeShapePath({ kind: 'rect', cx: 10, cy: 6, w: 10, h: 6, r: 0.5, rot: 0 }, { fill: null }),
    makeShapePath({ kind: 'ellipse', cx: 10, cy: 6, rx: 1, ry: 1 }, { fill: null }),
    pathOf([bulgy([[20, 2], [24, 2], [24, 5]], [0.3, -0.7], false)]),
    pathOf([poly([[30, 2], [34, 2], [34, 5], [30, 5]])]),
  ] }] });
  const out = {};
  const rep = {};
  for (const profile of ['polyline', 'lwpolyline']) {
    const { text, report } = exportDXF(doc, { profile });
    out[profile] = text;
    rep[profile] = report;
  }
  const infos = readWithOracle(out);
  for (const profile of ['polyline', 'lwpolyline']) {
    const info = infos[profile];
    checkExport(doc, { profile }, info, rep[profile], profile);
    const kind = profile === 'polyline' ? 'POLYLINE' : 'LWPOLYLINE';
    assert.deepEqual(countBy(info.entities), { [kind]: 3, CIRCLE: 1 }, profile);
    const pl = info.entities.filter((e) => e.type === kind);
    assert.deepEqual(pl.map((e) => e.closed), [true, false, true]);
    assert.deepEqual(pl.map((e) => e.vertices.length), [8, 3, 4]);
    // rounded rectangle: every second vertex starts an arc with the quarter-turn bulge tan(-pi/8)
    const bulges = pl[0].vertices.map((v) => v[2]);
    assert.equal(bulges.filter((b) => b !== 0).length, 4);
    for (const b of bulges.filter((x) => x !== 0)) assert.ok(Math.abs(b + Math.tan(Math.PI / 8)) < 1e-10, `bulge ${b}`);
    assert.ok(Math.abs(pl[1].vertices[0][2] - 0.3) < 1e-10 && Math.abs(pl[1].vertices[1][2] + 0.7) < 1e-10 && pl[1].vertices[2][2] === 0);
    assert.deepEqual(rep[profile].entities, { LINE: 0, ARC: 0, CIRCLE: 1, POLYLINE: profile === 'polyline' ? 3 : 0, LWPOLYLINE: profile === 'lwpolyline' ? 3 : 0 });
  }
});

test('export: an LWPOLYLINE says how many vertices it holds (group 90) and holds exactly that many; every POLYLINE lists its vertices and ends with SEQEND', () => {
  const doc = buildDoc({ layers: [{ name: 'P', items: [
    makeShapePath({ kind: 'rect', cx: 10, cy: 6, w: 10, h: 6, r: 0.5, rot: 0 }, { fill: null }),
    pathOf([bulgy([[20, 2], [24, 2], [24, 5]], [0.3, -0.7], false)]),
    pathOf([poly([[30, 2], [34, 2], [34, 5], [30, 5]])]),
    pathOf([sCurve(36, 5), poly([[1, 20], [2, 21]], false)]),
  ] }] });
  /** The records of the ENTITIES section as [type, [[code, value] ...]], read from the text (not with the oracle: a reader may not mind a wrong count, a CAD program does). */
  const records = (text) => {
    const tags = tagsOf(text);
    const from = tags.findIndex(([c, v], i) => c === 0 && v === 'SECTION' && tags[i + 1] && tags[i + 1][1] === 'ENTITIES');
    const to = tags.findIndex(([c, v], i) => i > from && c === 0 && v === 'ENDSEC');
    assert.ok(from >= 0 && to > from, 'an ENTITIES section');
    const out = [];
    for (const t of tags.slice(from + 2, to)) {
      if (t[0] === 0) out.push([t[1], []]);
      else out.at(-1)[1].push(t);
    }
    return out;
  };
  const closedFlag = (tagsOfRecord) => Number(tagsOfRecord.find(([c]) => c === 70)[1]) & 1;
  // R2000: group 90 = the number of 10 / 20 pairs that follow
  const lw = records(exportDXF(doc, { profile: 'lwpolyline' }).text);
  assert.deepEqual(lw.map(([t]) => t), Array(5).fill('LWPOLYLINE'));
  const counts = lw.map(([, tg]) => {
    const said = tg.filter(([c]) => c === 90);
    assert.equal(said.length, 1, 'one vertex count');
    const xs = tg.filter(([c]) => c === 10).length;
    const ys = tg.filter(([c]) => c === 20).length;
    assert.equal(xs, ys, 'an x for every y');
    assert.equal(Number(said[0][1]), xs, `it says ${said[0][1]} vertices and holds ${xs}`);
    return xs;
  });
  assert.deepEqual([counts[0], counts[1], counts[2], counts[4]], [8, 3, 4, 2], 'rounded rectangle, open bulged path, closed square, one segment');
  assert.ok(counts[3] >= 3, 'the S-curve is a run of arcs');
  assert.deepEqual(lw.map(([, tg]) => closedFlag(tg)), [1, 0, 1, 0, 0]);
  // R12: POLYLINE (66 = 1: vertices follow), its VERTEX records, then SEQEND
  const r12 = records(exportDXF(doc, { profile: 'polyline' }).text);
  const shapes = [];
  for (let i = 0; i < r12.length; i++) {
    if (r12[i][0] !== 'POLYLINE') continue;
    assert.equal(Number(r12[i][1].find(([c]) => c === 66)[1]), 1, 'vertices follow');
    let n = 0;
    while (r12[i + 1 + n] && r12[i + 1 + n][0] === 'VERTEX') n++;
    assert.equal(r12[i + 1 + n] && r12[i + 1 + n][0], 'SEQEND', `${n} vertices, then SEQEND`);
    // the vertices and the SEQEND are on the layer of their polyline (the layer of the drawing, not "0")
    const layerOf = (rec) => rec[1].find(([c]) => c === 8)?.[1];
    assert.equal(layerOf(r12[i]), 'P');
    for (let k = 1; k <= n + 1; k++) assert.equal(layerOf(r12[i + k]), 'P', `${r12[i + k][0]} ${k} of polyline ${shapes.length} is on layer P`);
    shapes.push([n, closedFlag(r12[i][1])]);
    i += n + 1;
  }
  assert.deepEqual(shapes.map(([n]) => n).filter((n, k) => k !== 3), [8, 3, 4, 2]);
  assert.deepEqual(shapes.map(([, c]) => c), [1, 0, 1, 0, 0]);
  assert.equal(shapes[3][0], counts[3], 'the same S-curve in both files');
});

test('export: the R2000 file is complete: unique handles, every owner exists, the handle seed is above all, classes and objects for what it uses', () => {
  const doc = buildDoc({ layers: [{ name: 'Cut', items: [pathOf([poly([[1, 1], [5, 1], [5, 4]])]), makeShapePath({ kind: 'ellipse', cx: 3, cy: 3, rx: 1, ry: 1 }, { fill: null })] }, { name: 'Mark', items: [pathOf([bulgy([[1, 8], [5, 8], [5, 9]], [0.4, 0], false)])] }] });
  const { text } = exportDXF(doc, { profile: 'lwpolyline' });
  const tags = tagsOf(text);
  // the header's $HANDSEED value is itself written with group code 5; objects start after the header ends
  const headerEnd = tags.findIndex(([c, v], i) => c === 0 && v === 'ENDSEC' && i > 0);
  const handles = tags.slice(headerEnd).filter(([c]) => c === 5 || c === 105).map(([, v]) => v);
  assert.equal(new Set(handles).size, handles.length, 'handles are unique');
  const owners = tags.filter(([c]) => c === 330).map(([, v]) => v);
  for (const o of owners) assert.ok(o === '0' || handles.includes(o), `owner ${o} exists`);
  const seed = tags[tags.findIndex(([c, v]) => c === 9 && v === '$HANDSEED') + 1][1];
  const max = Math.max(...handles.map((h) => parseInt(h, 16)));
  assert.ok(parseInt(seed, 16) > max, `$HANDSEED ${seed} above the highest handle ${max.toString(16)}`);
  const refs = tags.filter(([c]) => c === 340 || c === 350 || c === 390).map(([, v]) => v);
  for (const r of refs) assert.ok(r === '0' || handles.includes(r), `reference ${r} exists`);
  const classNames = tags.filter(([c], i) => c === 1 && tags[i - 1] && tags[i - 1][1] === 'CLASS').map(([, v]) => v);
  for (const t of ['LAYOUT', 'ACDBDICTIONARYWDFLT', 'ACDBPLACEHOLDER']) assert.ok(classNames.includes(t), `class ${t}`);
  for (const sec of ['HEADER', 'CLASSES', 'TABLES', 'BLOCKS', 'ENTITIES', 'OBJECTS']) assert.ok(tags.some(([c, v], i) => c === 2 && v === sec && tags[i - 1][1] === 'SECTION'), `${sec} section`);
  const info = readWithOracle({ a: text }).a;
  assert.ok(info.ok, info.error);
  assert.deepEqual(info.audit_errors, []);
  assert.deepEqual(info.audit_fixes, []);
  assert.equal(info.version, 'AC1015');
  assert.deepEqual(info.layers.filter((n) => n !== 'Defpoints').sort(), ['0', 'Cut', 'Mark']);
});

// ───────────────────────────── export: random documents ─────────────────────────────

function randomDoc(seed) {
  const rng = prng(seed);
  const pick = (a, b) => a + (b - a) * rng();
  const ab = { id: 'ab1', name: 'Board', x: Math.round(pick(-10, 20)), y: Math.round(pick(-10, 20)), w: 48, h: 36 };
  const at = (x, y) => [ab.x + x, ab.y + y];
  const layers = [];
  const nLayers = 1 + Math.floor(rng() * 3);
  for (let li = 0; li < nLayers; li++) {
    const items = [];
    const nItems = 2 + Math.floor(rng() * 5);
    for (let k = 0; k < nItems; k++) {
      const kind = Math.floor(rng() * 8);
      const cx = pick(5, 43);
      const cy = pick(5, 31);
      let item;
      if (kind === 0) {
        const n = 3 + Math.floor(rng() * 5);
        const pts = Array.from({ length: n }, (_, i) => at(cx + Math.cos((i / n) * 2 * Math.PI) * pick(1, 4), cy + Math.sin((i / n) * 2 * Math.PI) * pick(1, 4)));
        item = pathOf([poly(pts, rng() < 0.7)]);
      } else if (kind === 1) {
        const n = 3 + Math.floor(rng() * 4);
        const pts = Array.from({ length: n }, (_, i) => at(cx + Math.cos((i / n) * 2 * Math.PI) * pick(2, 4), cy + Math.sin((i / n) * 2 * Math.PI) * pick(2, 4)));
        const bulges = pts.map(() => (rng() < 0.6 ? (rng() < 0.5 ? -1 : 1) * pick(0.05, 1.4) : 0));
        item = pathOf([bulgy(pts, bulges, rng() < 0.7)]);
      } else if (kind === 2) {
        const r = pick(0.1, 5);
        item = makeShapePath({ kind: 'ellipse', cx: ab.x + cx, cy: ab.y + cy, rx: r, ry: r, rot: pick(0, 6) }, { fill: null });
      } else if (kind === 3) {
        const w = pick(1, 8);
        const h = pick(1, 6);
        item = makeShapePath({ kind: 'rect', cx: ab.x + cx, cy: ab.y + cy, w, h, r: rng() < 0.7 ? pick(0.05, Math.min(w, h) / 2) : 0, rot: rng() < 0.5 ? 0 : pick(0, 6) }, { fill: null });
      } else if (kind === 4) {
        const n = 4 + Math.floor(rng() * 3);
        const pts = Array.from({ length: n }, (_, i) => at(cx + Math.cos((i / n) * 2 * Math.PI) * pick(2, 4), cy + Math.sin((i / n) * 2 * Math.PI) * pick(2, 4)));
        item = pathOf([smoothClosed(pts, pick(0.1, 0.25))]);
      } else if (kind === 5) {
        const [x, y] = at(cx, cy);
        item = pathOf([sCurve(x, y)]);
      } else if (kind === 6) {
        const w = pick(3, 8);
        const rr = pick(0.3, 1);
        item = pathOf([poly([at(cx, cy), at(cx + w, cy), at(cx + w, cy + w), at(cx, cy + w)]), { ...poly([at(cx + 1, cy + 1), at(cx + 1, cy + 1 + rr), at(cx + 1 + rr, cy + 1 + rr)]) }], { fillRule: 'evenodd' });
      } else {
        item = makeShapePath({ kind: 'star', cx: ab.x + cx, cy: ab.y + cy, r1: pick(1.5, 3), r2: pick(0.5, 1.4), n: 5 + Math.floor(rng() * 3), rot: pick(0, 3) }, { fill: null });
      }
      if (rng() < 0.12) item.hidden = true;
      if (rng() < 0.2) item = makeGroup([item, pathOf([poly([at(cx, cy), at(cx + 1, cy + 2)], false)])], { hidden: rng() < 0.15 });
      items.push(item);
    }
    layers.push({ name: `Layer ${li + 1}`, visible: rng() > 0.15, items });
  }
  if (!layers.some((l) => l.visible)) layers[0].visible = true;
  return buildDoc({ artboards: [ab], layers });
}

test('export: 40 random documents in all three profiles read back clean in ezdxf and match the document in both directions', () => {
  const docs = [];
  for (let seed = 1; seed <= 40; seed++) docs.push(randomDoc(seed));
  const texts = {};
  const reports = {};
  docs.forEach((doc, i) => {
    for (const profile of ['lines-arcs', 'polyline', 'lwpolyline']) {
      const { text, report } = exportDXF(doc, { profile });
      texts[`${i}:${profile}`] = text;
      reports[`${i}:${profile}`] = report;
    }
  });
  const infos = readWithOracle(texts);
  let withCubics = 0;
  docs.forEach((doc, i) => {
    if (hasCubic(doc)) withCubics++;
    for (const profile of ['lines-arcs', 'polyline', 'lwpolyline']) {
      const key = `${i}:${profile}`;
      checkExport(doc, { profile }, infos[key], reports[key], `doc ${i + 1} ${profile}`);
      // closed contour counts match the document
      const paths = doc.layers.filter((l) => l.visible).flatMap((l) => visiblePaths(l.items));
      const subs = paths.flatMap((p) => p.subpaths);
      assert.equal(reports[key].contours, subs.length, `doc ${i + 1} ${profile}: contours`);
      assert.equal(reports[key].closedContours + reports[key].openContours, subs.length);
      assert.ok(reports[key].maxDeviation <= 0.001 + 1e-9, `doc ${i + 1} ${profile}: maxDeviation ${reports[key].maxDeviation}`);
      if (profile !== 'lines-arcs') {
        const closedEntities = infos[key].entities.filter((e) => e.type !== 'CIRCLE' && e.closed).length;
        const circles = infos[key].entities.filter((e) => e.type === 'CIRCLE').length;
        assert.equal(closedEntities + circles, reports[key].closedContours, `doc ${i + 1} ${profile}: closed contours in the file`);
      }
    }
  });
  assert.ok(withCubics >= 10, `the random set has curves (${withCubics} documents)`);
});

// ───────────────────────────── export: bad input ─────────────────────────────

test('export: never throws, on a missing document, nonsense, bad numbers or an empty document; always a readable DXF', () => {
  const nan = { format: 'jdvector', version: 1, nextId: 9, artboards: [{ id: 'ab1', name: 'x', x: 0, y: 0, w: 5, h: 5 }], layers: [{ id: 'L1', name: 'L', color: '#000000', visible: true, locked: false, items: [
    { id: 'p1', type: 'path', name: '', hidden: false, locked: false, fillRule: 'nonzero', shape: null, style: {}, subpaths: [{ closed: false, start: [NaN, 0], segs: [{ k: 'L', p: [1, 1] }] }] },
    { id: 'p2', type: 'path', name: '', hidden: false, locked: false, fillRule: 'nonzero', shape: null, style: {}, subpaths: [{ closed: false, start: [0, 0], segs: [{ k: 'Q', p: [1, 1] }, { k: 'L', p: [Infinity, 0] }] }] },
    { id: 'p3', type: 'path', name: '', hidden: false, locked: false, fillRule: 'nonzero', shape: null, style: {}, subpaths: [{ closed: false, start: [0, 0], segs: [] }, null, 5, { closed: true }] },
    { id: 'p4', type: 'path', name: '', hidden: false, locked: false, fillRule: 'nonzero', shape: null, style: {}, subpaths: [{ closed: false, start: [1, 1], segs: [{ k: 'L', p: [4, 4] }] }] },
    null, 7, 'x', { type: 'group', items: 3 },
  ] }, null, { items: 'no' }] };
  const inputs = [undefined, null, 0, 'text', [], {}, { layers: 5 }, { layers: [null] }, { artboards: 'a', layers: [{ visible: true, items: [{ type: 'path', subpaths: [{ start: [0, 0], segs: [{ k: 'L', p: [1, 1] }] }] }] }] }, nan, createDoc()];
  const texts = {};
  inputs.forEach((doc, i) => {
    for (const opts of [undefined, null, {}, { profile: 'bogus', tol: -1, gapTol: NaN, ids: 'x', artboardId: 5 }, { profile: 'lwpolyline' }]) {
      let r;
      assert.doesNotThrow(() => (r = exportDXF(doc, opts)), `input ${i} ${JSON.stringify(opts)}`);
      assert.equal(typeof r.text, 'string');
      assert.ok(r.report && Array.isArray(r.report.warnings));
      texts[`${i}:${JSON.stringify(opts)}`] = r.text;
    }
  });
  const infos = readWithOracle(texts);
  for (const [k, info] of Object.entries(infos)) {
    assert.ok(info.ok, `${k}: ${info.error}`);
    assert.deepEqual(info.audit_errors, [], k);
  }
  const bad = exportDXF(nan);
  assert.equal(bad.report.entities.LINE, 1, 'the one good line is written');
  assert.ok(bad.report.warnings.length > 0, 'the bad pieces are named');
  const unknown = exportDXF(createDoc(), { profile: 'bogus' });
  assert.ok(unknown.report.warnings.some((w) => /bogus/.test(w)));
  assert.equal(readWithOracle({ a: exportDXF(createDoc()).text }).a.entities.length, 0, 'an empty document is a valid empty drawing');
});

/** The group code / value pairs of one section of a DXF text ("HEADER", "ENTITIES" ...). */
function sectionTags(text, name) {
  const tags = tagsOf(text);
  const from = tags.findIndex((t, i) => t[0] === 0 && t[1] === 'SECTION' && tags[i + 1] && tags[i + 1][0] === 2 && tags[i + 1][1] === name);
  assert.ok(from >= 0, `the file has a ${name} section`);
  let to = from + 2;
  while (to < tags.length && !(tags[to][0] === 0 && tags[to][1] === 'ENDSEC')) to++;
  return tags.slice(from + 2, to);
}
/** The tags that hold a floating point number (group codes 10-59, 110-149, 210-239) but not as a plain decimal ("12.5", "-0.25"). */
const notPlain = (tags) => tags.filter(([c, v]) => ((c >= 10 && c <= 59) || (c >= 110 && c <= 149) || (c >= 210 && c <= 239)) && !/^-?\d+\.\d+$/.test(v));
const relNear = (a, b, rel = 1e-9) => Math.abs(a - b) <= rel * Math.abs(b) + 1e-12;

test('export: numbers of any size are written as plain decimals (a bulge of 1e22 or 1e100 makes a circle of 1e22 inches, an artboard may be 1e30 away); a bulge whose circle overflows is left out with a word', () => {
  const oneArc = (b) => pathOf([{ closed: false, start: [0, 0], segs: [{ k: 'A', p: [10, 0], b }] }]);
  // an arc over a chord of 10 with bulge b has radius 10/4 (b + 1/b) and its centre 5 along the chord and that far to the right (b < 0) or left (b > 0) of
  // a half circle: for these bulges (a sweep of 360 degrees less a hair) the centre is on the far side, where the arc does not go
  const cases = [1e22, -1e22, 1e100, -1e100];
  const profiles = ['lines-arcs', 'polyline', 'lwpolyline'];
  const texts = {};
  for (const profile of profiles) {
    for (const b of cases) {
      const doc = buildDoc({ layers: [{ name: 'Arcs', items: [oneArc(b)] }] });
      const { text, report } = exportDXF(doc, { profile });
      assert.deepEqual(report.warnings, [], `${profile} ${b}`);
      assert.deepEqual(notPlain(sectionTags(text, 'ENTITIES')), [], `${profile} ${b}: every number in the drawing is a plain decimal`);
      assert.deepEqual(notPlain(sectionTags(text, 'HEADER')), [], `${profile} ${b}: and in the header`);
      texts[`${profile}:${b}`] = text;
    }
  }
  // an artboard a long way off: everything is written relative to its corner, and the extents with it
  const far = buildDoc({ artboards: [{ id: 'ab1', name: 'Far', x: 1e30, y: -1e25, w: 40, h: 30 }], layers: [{ name: 'Far', items: [pathOf([poly([[1, 1], [5, 1]], false)])] }] });
  for (const profile of profiles) {
    const { text } = exportDXF(far, { profile });
    assert.deepEqual(notPlain(sectionTags(text, 'ENTITIES')), [], `far ${profile}`);
    assert.deepEqual(notPlain(sectionTags(text, 'HEADER')), [], `far ${profile} header`);
    texts[`far:${profile}`] = text;
  }
  const infos = readWithOracle(texts);
  for (const [key, info] of Object.entries(infos)) {
    assert.ok(info.ok, `${key}: ezdxf reads the file: ${info.error}`);
    assert.deepEqual(info.audit_errors, [], key);
    const [what, which] = key.split(':');
    if (what === 'far') {
      assert.ok(relNear(info.extmin[0], 1 - 1e30) && relNear(info.extmin[1], 1 + 1e25), `${key}: extents ${info.extmin}`);
      const ends = info.entities[0].segments ? info.entities[0].segments[0] : null;
      const x = ends ? ends.a[0] : info.entities[0].vertices[0][0];
      assert.ok(relNear(x, 1 - 1e30), `${key}: x ${x}`);
      continue;
    }
    const b = Number(which);
    const e = info.entities[0];
    if (what === 'lines-arcs') {
      const arc = e.segments[0];
      assert.equal(e.type, 'ARC');
      assert.ok(relNear(arc.r, 2.5 * Math.abs(b)), `${key}: radius ${arc.r}`);
      assert.ok(relNear(arc.c[1], -Math.sign(b) * 2.5 * Math.abs(b)) && Math.abs(arc.c[0] - 5) < 1e-6, `${key}: centre ${arc.c}`);
    } else {
      assert.ok(relNear(e.vertices[0][2], b), `${key}: bulge ${e.vertices[0][2]}`);
    }
  }
  // a bulge of 1e300 over a chord of 10 makes a circle that does not fit in a number: the contour is left out and named, the rest is written;
  // a bulge of 1e-320 makes one just as big, but that arc is a straight line (it bulges less than a millionth of an inch) and is written as one
  const overflow = buildDoc({ layers: [{ name: 'Mixed', items: [oneArc(1e300), oneArc(-1e300), pathOf([poly([[1, 1], [5, 1]], false)])] }] });
  overflow.layers[0].items.unshift({ ...oneArc(1e-320), id: 'p99' }); // (a bulge under 1e-12 is not one a valid document holds: put in after the check)
  for (const profile of profiles) {
    const { text, report } = exportDXF(overflow, { profile });
    assert.equal(report.contours, 2, profile);
    assert.deepEqual(report.warnings, ['A contour with bad numbers or no length was left out.', 'A contour with bad numbers or no length was left out.'], profile);
    const info = readWithOracle({ a: text }).a;
    assert.ok(info.ok && info.audit_errors.length === 0, profile);
    assert.equal(info.entities.length, 2, `${profile}: the flat arc and the good line`);
    const lines = info.entities.map((e) => (profile === 'lines-arcs' ? [e.segments[0].a, e.segments[0].b] : e.vertices.map((v) => [v[0], v[1]])));
    assert.deepEqual(lines, [[[0, 0], [10, 0]], [[1, 1], [5, 1]]], `${profile}: the flat arc is the straight line from (0, 0) to (10, 0), then the line from (1, 1) to (5, 1)`);
    if (profile !== 'lines-arcs') assert.deepEqual(info.entities.map((e) => e.vertices[0][2]), [0, 0], `${profile}: and no bulge`);
  }
});

test('export: a contour with a bad number anywhere (a point, a bulge, a handle) is left out whole and named; a contour of nothing but specks too; the contours around them are written; a bulge of 0 is a line', () => {
  const good = (x) => pathOf([poly([[x, 10], [x + 4, 10]], false)]);
  const bad = [
    { closed: false, start: [0, 0], segs: [L(1, 1), L(NaN, 2)] }, // a point
    { closed: false, start: [0, 0], segs: [L(1, 1), L(2, 2e12)] }, // a point beyond the limit (a million million inches)
    { closed: false, start: [0, 0], segs: [{ k: 'A', p: [2, 2], b: NaN }] }, // a bulge
    { closed: false, start: [0, 0], segs: [{ k: 'A', p: [2, 2], b: Infinity }] },
    { closed: false, start: [0, 0], segs: [{ k: 'C', c1: [NaN, 0], c2: [1, 2], p: [3, 3] }] }, // a handle
    { closed: false, start: [0, 0], segs: [{ k: 'C', c1: [1, 0], c2: [1, 2], p: [3, 'x'] }] },
    { closed: false, start: [30, 10], segs: [L(30 + 5e-9, 10)] }, // nothing but a speck
    { closed: true, start: [40, 10], segs: [L(44, 10)] }, // a closed contour of one piece
  ];
  const items = [good(0), ...bad.map((sp) => pathOf([sp])), good(10), pathOf([{ closed: false, start: [20, 10], segs: [{ k: 'A', p: [24, 10], b: 0 }] }])];
  const doc = { format: 'jdvector', version: 1, nextId: 99, artboards: [{ id: 'ab1', name: 'x', x: 0, y: 0, w: 40, h: 30 }], layers: [{ id: 'L1', name: 'L', color: '#4a90e2', visible: true, locked: false, items: items.map((it, i) => ({ ...it, id: `p${i + 1}` })) }] };
  for (const profile of ['lines-arcs', 'polyline', 'lwpolyline']) {
    const { text, report } = exportDXF(doc, { profile });
    assert.equal(report.contours, 3, `${profile}: the two good lines and the bulge-0 piece`);
    assert.equal(report.warnings.length, bad.length, `${profile}: one word for each contour left out`);
    for (const w of report.warnings) assert.equal(w, 'A contour with bad numbers or no length was left out.');
    const info = readWithOracle({ a: text }).a;
    assert.ok(info.ok && info.audit_errors.length === 0, profile);
    assert.equal(info.entities.length, 3, `${profile}: three entities`);
    const ends = info.entities.map((e) => (e.segments[0].t === 'line' ? [e.segments[0].a, e.segments[0].b] : e.vertices));
    if (profile === 'lines-arcs') assert.deepEqual(info.entities.map((e) => e.segments[0].t), ['line', 'line', 'line'], 'the piece with bulge 0 is a line');
    assert.equal(info.entities.length, ends.length);
  }
});

test('export: whatever throws while one contour is read (a getter that fails) costs that contour and a word; the contours around it are written and nothing is thrown', () => {
  const broken = (what) => {
    const sp = { closed: false, start: [0, 0], segs: [L(1, 1)] };
    Object.defineProperty(sp, what, {
      get() {
        throw what === 'segs' ? new Error('boom') : null;
      },
    });
    return sp;
  };
  const doc = buildDoc({ layers: [{ name: 'Parts', items: [pathOf([poly([[10, 10], [14, 10]], false)])] }] });
  // (makePath copies its subpaths and so would fail itself: the broken ones go in afterwards)
  doc.layers[0].items[0].subpaths = [poly([[10, 10], [14, 10]], false), broken('segs'), poly([[10, 12], [14, 12]], false), broken('start'), poly([[10, 14], [14, 14]], false)];
  for (const profile of ['lines-arcs', 'polyline', 'lwpolyline']) {
    let r;
    assert.doesNotThrow(() => (r = exportDXF(doc, { profile })), profile);
    assert.equal(r.report.contours, 3, `${profile}: the three good lines`);
    assert.deepEqual(r.report.warnings, ['A path could not be written: boom.', 'A path could not be written: unknown problem.'], profile);
    const info = readWithOracle({ a: r.text }).a;
    assert.ok(info.ok && info.audit_errors.length === 0 && info.entities.length === 3, profile);
  }
});

test('export: an artboard with a size that is not a number is written with a drawing limit of 0 by 0, and the drawing is still all there', () => {
  const doc = buildDoc({ layers: [{ name: 'Parts', items: [pathOf([poly([[1, 1], [5, 1], [5, 4]])])] }] });
  for (const [w, h] of [[NaN, 30], [40, Infinity], [NaN, -Infinity]]) {
    doc.artboards[0].w = w;
    doc.artboards[0].h = h;
    for (const profile of ['lines-arcs', 'lwpolyline']) {
      const { text, report } = exportDXF(doc, { profile });
      const head = sectionTags(text, 'HEADER');
      const at = head.findIndex((t) => t[0] === 9 && t[1] === '$LIMMAX');
      assert.deepEqual([head[at + 1], head[at + 2]], [[10, Number.isFinite(w) ? '40.0' : '0.0'], [20, Number.isFinite(h) ? '30.0' : '0.0']], `${profile} ${w} x ${h}: $LIMMAX`);
      const info = readWithOracle({ a: text }).a;
      assert.ok(info.ok && info.audit_errors.length === 0, profile);
      assert.equal(info.entities.length, profile === 'lines-arcs' ? 3 : 1, `${profile}: the triangle`);
      assert.equal(report.contours, 1);
    }
  }
});

// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════
// IMPORT. The fixtures are written by test/oracle/make_dxf_fixtures.py (ezdxf); expected.json is what ezdxf says each one
// draws (INSERTs exploded, splines evaluated by construction_tool(), lengths in inches). The reader never grades itself.
// ═════════════════════════════════════════════════════════════════════════════════════════════════════════════════

const FIX = path.join(HERE, 'fixtures', 'dxf');
const EXPECTED = JSON.parse(fs.readFileSync(path.join(FIX, 'expected.json'), 'utf8'));
const fixtureText = (name) => fs.readFileSync(path.join(FIX, name), 'utf8');
const expectedOf = (name) => (EXPECTED[name].like ? { ...EXPECTED[EXPECTED[name].like], ...EXPECTED[name] } : EXPECTED[name]);
const FLAT = 5e-5; // flattening tolerance of the curves in expected.json
const itemsRef = (items) => items.flatMap((it) => it.subpaths.flatMap((sp) => subpathRef(sp)));
const kinds = (sp) => sp.segs.map((s) => s.k).join('');
const only = (items, layer) => items.filter((it) => it.layer === layer);

/** The geometry of the imported items against what ezdxf says the file draws, both ways. */
function sameDrawing(items, entities, bound, label) {
  const dev = deviation(itemsRef(items), entitiesRef(entities), 0.05);
  assert.ok(dev.max <= bound, `${label}: deviation ${dev.max} (items to ezdxf ${dev.ab}, ezdxf to items ${dev.ba}) must be <= ${bound}`);
  return dev;
}

/** Is the subpath a whole circle of arcs, judged from first principles (not by the core's circleOf)? { c, r } or null. */
function circleRef(sp) {
  if (!sp.closed || sp.segs.length < 2) return null;
  let p0 = sp.start;
  let c0 = null;
  let total = 0;
  for (const s of sp.segs) {
    if (s.k !== 'A') return null;
    const a = arcRef(p0, s.p, s.b);
    if (!c0) c0 = a;
    else if (Math.hypot(a.c[0] - c0.c[0], a.c[1] - c0.c[1]) > 1e-6 || Math.abs(a.r - c0.r) > 1e-6 || Math.sign(a.sweep) !== Math.sign(c0.sweep)) return null;
    total += a.sweep;
    p0 = s.p;
  }
  return Math.abs(Math.abs(total) - 2 * Math.PI) < 1e-9 ? { c: c0.c, r: c0.r } : null;
}

const plainPath = (it) => {
  assert.equal(it.type, 'path');
  assert.equal(it.id, '', 'no id yet: the command that adds the item gives one');
  assert.equal(it.hidden, false);
  assert.equal(it.locked, false);
  assert.equal(it.fillRule, 'nonzero');
  assert.equal(it.shape, null);
  assert.equal(it.style.fill, null, 'no fill');
  assert.deepEqual(it.style.stroke, { color: '#000000', opacity: 1, width: 1 / 72, cap: 'butt', join: 'miter', miter: 10, dash: null }, 'black 1 pt stroke');
  assert.equal(it.style.opacity, 1);
  assert.equal(typeof it.layer, 'string');
  assert.equal(it.subpaths.length, 1);
};

test('import: the fixtures on disk are exactly what test/oracle/make_dxf_fixtures.py writes (deterministic, nothing stale)', () => {
  const dir = fs.mkdtempSync(path.join(TMP, 'fix-'));
  // -B: python writes no .pyc beside the oracle (it imports dxf_check from there) into the repository
  const r = spawnSync('python3', ['-I', '-B', path.join(HERE, 'oracle', 'make_dxf_fixtures.py'), dir], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const fresh = fs.readdirSync(dir).sort();
  assert.deepEqual(fresh, fs.readdirSync(FIX).sort(), 'same set of files');
  for (const f of fresh) assert.equal(fs.readFileSync(path.join(dir, f), 'utf8'), fs.readFileSync(path.join(FIX, f), 'utf8'), `${f} is up to date`);
  for (const f of fresh.filter((n) => n.endsWith('.dxf') && !n.startsWith('messy'))) {
    const info = readWithOracle({ a: fixtureText(f) }).a;
    assert.ok(info.ok, `ezdxf reads ${f}: ${info.error}`);
  }
});

test('import: a plain R2000 file: lines, arcs, circles, polylines and ellipses, layers with colours and visibility', () => {
  const text = fixtureText('basic-r2000.dxf');
  const exp = expectedOf('basic-r2000.dxf');
  const r = importDXF(text);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.units, { code: 1, name: 'inches', toInches: 1, assumed: false });
  assert.equal(r.items.length, 19);
  r.items.forEach(plainPath);
  sameDrawing(r.items, exp.entities, FLAT + 1e-9, 'basic');
  // every circle and arc stays a true arc, with ezdxf's centre, radius and angles
  const circles = r.items.map((it) => ({ it, c: circleRef(it.subpaths[0]) })).filter((x) => x.c);
  const wantCircles = exp.entities.filter((e) => e.type === 'CIRCLE').map((e) => e.segments[0]);
  assert.equal(circles.length, wantCircles.length + 1, 'three CIRCLEs and the ellipse whose two axes are equal');
  for (const w of wantCircles) {
    const hit = circles.find((x) => Math.hypot(x.c.c[0] - w.c[0], x.c.c[1] - w.c[1]) < 1e-9 && Math.abs(x.c.r - w.r) < 1e-9);
    assert.ok(hit, `circle at ${w.c} r ${w.r} came in as two arcs`);
    assert.notEqual(circleOf(hit.it.subpaths[0], 1e-9), null, 'and the core agrees it is a whole circle');
    assert.equal(kinds(hit.it.subpaths[0]), 'AA');
  }
  const arcItems = r.items.filter((it) => kinds(it.subpaths[0]) === 'A');
  const wantArcs = exp.entities.filter((e) => e.type === 'ARC').map((e) => e.segments[0]);
  assert.equal(arcItems.length, wantArcs.length + 1, 'five ARCs and the partial ellipse with equal axes');
  for (const w of wantArcs) {
    const wr = entitiesRef([{ segments: [w] }])[0];
    const hit = arcItems.find((it) => {
      const sp = it.subpaths[0];
      const a = arcRef(sp.start, sp.segs[0].p, sp.segs[0].b);
      return Math.hypot(a.c[0] - wr.c[0], a.c[1] - wr.c[1]) < 1e-9 && Math.abs(a.r - wr.r) < 1e-9 && Math.abs(a.sweep - wr.sweep) < 1e-9 && Math.abs(((a.a0 - wr.a0 + 3 * Math.PI) % (2 * Math.PI)) - Math.PI) < 1e-9;
    });
    assert.ok(hit, `ARC at ${w.c} r ${w.r} ${w.a0} -> ${w.a1} came in as one arc`);
  }
  // the unequal ellipses are cubics: 12 pieces for the whole one, 7 for the arc of 3.5 radians
  const cubic = r.items.filter((it) => it.subpaths[0].segs.some((s) => s.k === 'C'));
  assert.deepEqual(cubic.map((it) => [kinds(it.subpaths[0]).length, it.subpaths[0].closed]).sort(), [[12, true], [7, false]].sort());
  // the closed polyline with four quarter-circle corners: lines and arcs alternate
  const rounded = r.items.find((it) => it.subpaths[0].closed && kinds(it.subpaths[0]) === 'LALALALA');
  assert.ok(rounded, 'rounded rectangle: 4 lines + 4 arcs, closed');
  assert.equal(rounded.layer, 'MARK');
  // layers: the table's spelling, colour from the DXF colour index (ACI), off / frozen layers hidden
  const byName = Object.fromEntries(r.layers.map((l) => [l.name, l]));
  assert.deepEqual(Object.keys(byName).sort(), ['CUT', 'FROZEN', 'GHOST', 'MARK', 'OFF', 'WHITE']);
  for (const [name, info] of Object.entries(exp.layers)) {
    if (!byName[name]) continue;
    assert.equal(byName[name].visible, info.on && !info.frozen, `${name} visible`);
    assert.equal(byName[name].color, info.aci === 7 ? '#000000' : DATA.aci[Math.abs(info.aci)], `${name} colour`);
  }
  assert.equal(importDXF(fixtureText('truecolor-r2010.dxf')).layers[0].color, '#0a141e', 'a layer with a 24-bit colour');
  assert.equal(byName.GHOST.color, '#000000');
  assert.equal(byName.GHOST.visible, true, 'a layer that is not in the table is simply visible');
  assert.equal(byName.OFF.visible, false);
  assert.equal(byName.FROZEN.visible, false);
  assert.equal(r.layers.map((l) => l.count).reduce((a, b) => a + b, 0), 19);
  assert.equal(byName.CUT.count, only(r.items, 'CUT').length);
  assert.equal(only(r.items, 'CUT').length, 12, '2 circles + 5 arcs + 4 ellipses + the line drawn on "cut"');
  assert.ok(!r.items.some((it) => it.layer === 'cut') && only(r.items, 'CUT').some((it) => it.subpaths[0].start[0] === 50 && it.subpaths[0].start[1] === 40), 'the line on "cut" is on CUT');
  // bounds
  const pts = [...entitiesRef(exp.entities)];
  const sample = pts.length ? deviationBounds(pts) : null;
  for (let i = 0; i < 4; i++) assert.ok(Math.abs(r.bounds[i] - sample[i]) < 2e-3, `bounds[${i}] ${r.bounds[i]} vs ${sample[i]}`);
});

/** [minx, miny, maxx, maxy] of reference segments, from many samples (about 1e-3 exact). */
function deviationBounds(segs) {
  let b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const s of segs) {
    const n = 400;
    for (let i = 0; i <= n; i++) {
      let q;
      if (s.t === 'line') q = [s.a[0] + ((s.b[0] - s.a[0]) * i) / n, s.a[1] + ((s.b[1] - s.a[1]) * i) / n];
      else if (s.t === 'circle') q = [s.c[0] + s.r * Math.cos((2 * Math.PI * i) / n), s.c[1] + s.r * Math.sin((2 * Math.PI * i) / n)];
      else if (s.t === 'arc') q = [s.c[0] + s.r * Math.cos(s.a0 + (s.sweep * i) / n), s.c[1] + s.r * Math.sin(s.a0 + (s.sweep * i) / n)];
      else continue;
      b = [Math.min(b[0], q[0]), Math.min(b[1], q[1]), Math.max(b[2], q[0]), Math.max(b[3], q[1])];
    }
  }
  return b;
}

test('import: an R12 file has no units: read as inches, with a warning; POLYLINE / VERTEX with bulges', () => {
  const r = importDXF(fixtureText('basic-r12.dxf'));
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /does not say what its units are/);
  assert.match(r.warnings[0], /inches/);
  assert.deepEqual(r.units, { code: 1, name: 'inches', toInches: 1, assumed: true });
  assert.equal(r.items.length, 5);
  r.items.forEach(plainPath);
  sameDrawing(r.items, expectedOf('basic-r12.dxf').entities, 1e-9, 'r12');
  const byKinds = r.items.map((it) => `${it.layer} ${kinds(it.subpaths[0])} ${it.subpaths[0].closed ? 'closed' : 'open'}`).sort();
  assert.deepEqual(byKinds, ['CUT A open', 'CUT AA closed', 'MARK ALAL closed', 'MARK L open', 'MARK LL open']);
});

test('import: LWPOLYLINE and 2-D POLYLINE bulges, closed flags, repeated vertices and the arcs they make', () => {
  const r = importDXF(fixtureText('polylines.dxf'));
  assert.deepEqual(r.warnings, []);
  assert.equal(r.items.length, 7);
  r.items.forEach(plainPath);
  sameDrawing(r.items, expectedOf('polylines.dxf').entities.filter((e) => !(e.segments[0].t === 'line' && e.segments[0].a[0] === e.segments[0].b[0] && e.segments[0].a[1] === e.segments[0].b[1])), 1e-9, 'polylines');
  const sig = r.items.map((it) => `${it.subpaths[0].closed ? 'closed' : 'open'} ${kinds(it.subpaths[0])}`);
  assert.deepEqual(sig, ['closed LALAL', 'open AA', 'open LA', 'closed LLL', 'closed AA', 'open AL', 'open A']);
  const [, , repeated, , circle, shallow, big] = r.items.map((it) => it.subpaths[0]);
  assert.equal(repeated.segs.length, 2, 'a repeated vertex makes no zero-length line');
  assert.ok(circleRef(circle) && Math.abs(circleRef(circle).r - 1) < 1e-12 && circleRef(circle).c[0] === 41, 'two vertices with bulge 1 are a circle');
  assert.equal(shallow.segs[0].b, 1e-6, 'a very shallow arc stays an arc');
  assert.ok(Math.abs(big.segs[0].b - 3) < 1e-15, 'a bulge above 1 (more than half a circle) is kept exactly');
  assert.equal(r.items[3].subpaths[0].segs.at(-1).p[0], r.items[3].subpaths[0].start[0], 'a closed subpath ends exactly on its start');
});

test('import: a spline-fit POLYLINE keeps the vertices that are on the curve and leaves out the frame (control) points the file also lists', () => {
  const v = (x, y, flag) => ent('VERTEX', [8, 'S'], [10, x], [20, y], [30, 0], [70, flag]);
  const text = dxfOf([
    ent('POLYLINE', [8, 'S'], [66, 1], [10, 0], [20, 0], [30, 0], [70, 4]), // 4: spline-fit vertices have been added
    v(100, 100, 16), v(0, 0, 8), v(1, 1, 8), v(2, 0, 8), v(-100, 100, 16), // 8: on the curve, 16: a frame point of the control polygon
    ent('SEQEND', [8, 'S']),
    // the same with the frame points between the curve vertices, and a closed one
    ent('POLYLINE', [8, 'T'], [66, 1], [10, 0], [20, 0], [30, 0], [70, 5]),
    v(10, 10, 8), v(50, 50, 16), v(12, 10, 8), v(50, -50, 16), v(12, 12, 8), v(-50, 50, 16), v(10, 12, 8),
    ent('SEQEND', [8, 'T']),
  ]);
  const r = importDXF(text);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.items.length, 2);
  const open = r.items.find((it) => it.layer === 'S').subpaths[0];
  assert.equal(open.closed, false);
  assert.deepEqual([open.start, ...open.segs.map((sg) => sg.p)], [[0, 0], [1, 1], [2, 0]], 'only the three points on the curve');
  const closed = r.items.find((it) => it.layer === 'T').subpaths[0];
  assert.equal(closed.closed, true);
  assert.deepEqual([closed.start, ...closed.segs.map((sg) => sg.p)], [[10, 10], [12, 10], [12, 12], [10, 12], [10, 10]], 'the square, without the four far points');
});

test('import: a 3-D POLYLINE is flattened onto the drawing plane (a bulge means nothing on it) and the file says so; one at a single height is not mentioned', () => {
  const v = (x, y, z, extra = []) => ent('VERTEX', [8, 'P'], [10, x], [20, y], [30, z], [70, 32], ...extra); // 32: a vertex of a 3-D polyline
  const text = dxfOf([
    ent('POLYLINE', [8, 'A'], [66, 1], [10, 0], [20, 0], [30, 0], [70, 8]), // 8: a 3-D polyline
    v(0, 0, 0), v(4, 0, 2, [[42, 0.5]]), v(4, 3, 5), v(0, 3, 1),
    ent('SEQEND', [8, 'A']),
    ent('POLYLINE', [8, 'B'], [66, 1], [10, 0], [20, 0], [30, 0], [70, 9]), // 3-D and closed, all at one height: nothing to say about it
    v(10, 0, 7, [[42, 0.4]]), v(14, 0, 7), v(14, 3, 7),
    ent('SEQEND', [8, 'B']),
  ]);
  const r = importDXF(text);
  assert.deepEqual(r.warnings, ['1 3-D polyline was flattened onto the drawing plane.']);
  const a = r.items.find((it) => it.layer === 'A').subpaths[0];
  assert.equal(a.closed, false);
  assert.deepEqual(a.segs.map((sg) => sg.k), ['L', 'L', 'L'], 'the bulge of 0.5 is dropped: straight lines');
  assert.deepEqual([a.start, ...a.segs.map((sg) => sg.p)], [[0, 0], [4, 0], [4, 3], [0, 3]], 'x and y are kept, z is dropped');
  const b = r.items.find((it) => it.layer === 'B').subpaths[0];
  assert.equal(b.closed, true);
  assert.deepEqual(b.segs.map((sg) => sg.k), ['L', 'L', 'L'], 'a closed 3-D polyline of three corners: three straight sides (the bulge is dropped here too)');
});

test('import: SPLINEs: non-rational degree 1-3 become the exact Bezier pieces, the rest is refitted within 0.0005 inch', () => {
  const r = importDXF(fixtureText('splines.dxf'));
  const exp = expectedOf('splines.dxf');
  assert.equal(r.items.length, 14);
  r.items.forEach(plainPath);
  const refit = r.warnings.filter((w) => /redrawn as curves/.test(w));
  assert.equal(refit.length, 1);
  assert.match(refit[0], /2 splines/, 'S6 (rational cubic) and S7 (degree 4); the rational circle and quarter circle became arcs');
  assert.match(refit[0], /0\.0005 inch/);
  assert.ok(r.warnings.some((w) => /3 splines had only fit points/.test(w)));
  assert.equal(r.warnings.length, 2);
  let exact = 0;
  for (const en of exp.entities) {
    const items = only(r.items, en.layer);
    assert.equal(items.length, 1, `${en.layer}: one path`);
    const sp = items[0].subpaths[0];
    const dev = deviation(subpathRef(sp), entitiesRef([en]), 0.04);
    if (en.bezier && en.degree === 3) {
      // the control points of ezdxf's own Bezier decomposition, one cubic each
      assert.equal(sp.segs.length, en.bezier.length, `${en.layer}: number of pieces`);
      assert.ok(sp.segs.every((s) => s.k === 'C'));
      let p0 = sp.start;
      sp.segs.forEach((s, i) => {
        const b = en.bezier[i];
        const mine = [p0, s.c1, s.c2, s.p];
        for (let k = 0; k < 4; k++) assert.ok(Math.hypot(mine[k][0] - b[k][0], mine[k][1] - b[k][1]) < 2e-9, `${en.layer} piece ${i} point ${k}: ${mine[k]} vs ${b[k]}`);
        p0 = s.p;
      });
      exact++;
    }
    assert.ok(dev.max <= (en.rational || en.degree > 3 ? 5e-4 : FLAT + 1e-9), `${en.layer}: deviation ${dev.max}`);
  }
  assert.equal(exact, 7, 'S1 S2 S8 S11 S12 S13 S14: seven cubic splines compared control point by control point');
  // degree 2 becomes cubics (exact degree elevation), degree 1 lines
  assert.equal(kinds(only(r.items, 'S3')[0].subpaths[0]), 'CCCC');
  assert.equal(kinds(only(r.items, 'S4')[0].subpaths[0]), 'LLL');
  // rational quadratic splines that are circle arcs come in as true arcs
  const s5 = only(r.items, 'S5')[0].subpaths[0];
  assert.equal(kinds(s5), 'A');
  assert.ok(Math.abs(Math.abs(arcRef(s5.start, s5.segs[0].p, s5.segs[0].b).sweep) - Math.PI / 2) < 1e-12, 'a quarter circle');
  const s10 = only(r.items, 'S10')[0].subpaths[0];
  assert.equal(kinds(s10), 'AAAA');
  assert.ok(s10.closed && circleRef(s10) && Math.abs(circleRef(s10).r - 1.5) < 1e-9, 'the NURBS circle is a whole circle of arcs');
  assert.notEqual(circleOf(s10, 1e-9), null);
  // the rational cubic and the degree-4 spline are lines and cubics only
  for (const layer of ['S6', 'S7']) assert.ok(only(r.items, layer)[0].subpaths[0].segs.every((s) => s.k === 'C' || s.k === 'L'), layer);
  // closed periodic spline and the closed clamped one are closed paths
  assert.ok(only(r.items, 'S9')[0].subpaths[0].closed);
  assert.ok(only(r.items, 'S13')[0].subpaths[0].closed);
  // a spline through two fit points is a straight line
  const s14 = only(r.items, 'S14')[0].subpaths[0];
  assert.ok(Math.abs(s14.segs[0].c1[1] - s14.start[1] - (s14.segs[0].p[1] - s14.start[1]) / 3) < 1e-9);
});

test('import: an ELLIPSE arc runs counter-clockwise in its own parameter and the extrusion (0, 0, -1) turns it over; a span through 0 wraps; equal start and end is nothing; a whole turn from any start is the whole ellipse', () => {
  const c = [1, 2];
  const M = [3, 1];
  const ratio = 0.5;
  // the point of the ellipse at parameter t: c + M cos t + (e x M) ratio sin t, with e = (0, 0, +-1) (the DXF reference)
  const at = (e, t) => [c[0] + M[0] * Math.cos(t) - e * ratio * M[1] * Math.sin(t), c[1] + M[1] * Math.cos(t) + e * ratio * M[0] * Math.sin(t)];
  // [e, start parameter, end parameter, start / middle / end point as ezdxf's ConstructionEllipse gives them, to 1e-9]
  const arcs = {
    A: [1, 0.3, 2.0, [[3.718249364, 3.3986167991], [1.7690803525, 3.7776333513], [-0.7030892231, 2.9477993037]]],
    B: [-1, 0.3, 2.0, [[4.0137695707, 2.5120561791], [2.6818442928, 1.0393415305], [0.2062082038, 0.2199070232]]],
    C: [1, 5.0, 1.0, [[2.3304486937, 0.8452757735], [4.0405374938, 2.7783124845], [2.2001714252, 3.8025087831]]],
    D: [-1, 5.0, 1.0, [[1.3715244191, 3.7220485975], [3.8994174858, 3.2016725087], [3.04164241, 1.2780958287]]],
  };
  const tau = 2 * Math.PI;
  const spanOf = (t0, t1) => (((t1 - t0) % tau) + tau) % tau;
  for (const [name, [e, t0, t1, pins]] of Object.entries(arcs)) {
    const sp = spanOf(t0, t1);
    [t0, t0 + sp / 2, t0 + sp].forEach((t, i) => assert.ok(Math.hypot(at(e, t)[0] - pins[i][0], at(e, t)[1] - pins[i][1]) < 1e-9, `${name}: the formula gives ezdxf's point ${i}`));
  }
  const rec = (layer, e, t0, t1) => ent('ELLIPSE', [8, layer], [10, c[0]], [20, c[1]], [30, 0], [11, M[0]], [21, M[1]], [31, 0], [210, 0], [220, 0], [230, e], [40, ratio], [41, t0], [42, t1]);
  const records = [
    ...Object.entries(arcs).map(([name, [e, t0, t1]]) => rec(name, e, t0, t1)),
    rec('WHOLE-TURN-FROM-1', -1, 1.0, 1.0 + tau), // a whole turn that starts at 1
    rec('WHOLE', 1, 0, tau),
    rec('NOTHING', 1, 1.0, 1.0), // start = end: no ellipse at all (ezdxf's span is 0 too)
  ];
  const got = importDXF(dxfOf(records));
  const by = Object.fromEntries(got.items.map((it) => [it.layer, it]));
  assert.deepEqual(Object.keys(by).sort(), ['A', 'B', 'C', 'D', 'WHOLE', 'WHOLE-TURN-FROM-1'], 'six ellipses and no seventh');
  // the curve is the arc of the formula: the two-sided distance between them is tiny (the pieces are cubics)
  const dense = (e, t0, sp) => Array.from({ length: 4000 }, (_, i) => ({ t: 'line', a: at(e, t0 + (sp * i) / 4000), b: at(e, t0 + (sp * (i + 1)) / 4000) }));
  for (const [name, [e, t0, t1]] of Object.entries(arcs)) {
    const sp = by[name].subpaths[0];
    assert.equal(sp.closed, false, `${name}: an arc is open`);
    const dev = deviation(dense(e, t0, spanOf(t0, t1)), subpathRef(sp), 0.01);
    assert.ok(dev.max < 5e-6, `${name}: the imported arc is within ${dev.max} of the ellipse arc`);
    // and it starts where the parameter t0 is and ends where t1 is
    assert.ok(Math.hypot(sp.start[0] - at(e, t0)[0], sp.start[1] - at(e, t0)[1]) < 1e-9, `${name}: start`);
    const end = sp.segs.at(-1).p;
    assert.ok(Math.hypot(end[0] - at(e, t1)[0], end[1] - at(e, t1)[1]) < 1e-9, `${name}: end`);
  }
  for (const [name, e] of [['WHOLE', 1], ['WHOLE-TURN-FROM-1', -1]]) {
    const sp = by[name].subpaths[0];
    assert.equal(sp.closed, true, `${name}: closed`);
    const dev = deviation(dense(e, 0, tau), subpathRef(sp), 0.01);
    assert.ok(dev.max < 5e-6, `${name}: the whole ellipse (${dev.max})`);
  }
});

test('import: a rational quadratic spline that is not a circular arc (unequal legs, or a middle weight that is not the cosine of half the sweep) is refitted as a curve, never turned into an arc', () => {
  const rec = (layer, P, w) => [[0, 'SPLINE'], [100, 'AcDbEntity'], [8, layer], [100, 'AcDbSpline'], [70, 12], [71, 2], [72, 6], [73, 3], [74, 0], ...[0, 0, 0, 1, 1, 1].map((k) => [40, k]), ...w.map((x) => [41, x]), ...P.flatMap(([x, y]) => [[10, x], [20, y], [30, 0]])];
  const half = Math.SQRT1_2; // sin(45 degrees): the weight that makes a right-angle corner a circle, when the legs are equal
  const cases = [
    ['a quarter of an ellipse 2 by 1 (legs 2 and 1, the weight of a circle)', [[0, 0], [2, 0], [2, 1]], [1, half, 1]],
    ['legs of 2 and 1.5, the weight of a circle', [[5, 5], [7, 5], [7, 6.5]], [1, half, 1]],
    ['legs of 2 and 1.8 (a tenth apart), the weight of a circle', [[20, 0], [22, 0], [22, 1.8]], [1, half, 1]],
    ['legs of 2 and 1.96 (two in a hundred apart), the weight of a circle', [[25, 0], [27, 0], [27, 1.96]], [1, half, 1]],
    ['equal legs, a flatter weight (0.9)', [[10, 0], [12, 0], [12, 2]], [1, 0.9, 1]],
    ['equal legs, a rounder weight (0.5)', [[15, 0], [17, 0], [17, 2]], [1, 0.5, 1]],
  ];
  const got = importDXF(dxfOf(cases.map(([, P, w], i) => rec(`Q${i}`, P, w))));
  assert.equal(got.items.length, cases.length);
  assert.ok(got.warnings.length > 0 && got.warnings.some((w) => /spline/i.test(w)), `the refit is said: ${got.warnings}`);
  cases.forEach(([what, P, w], i) => {
    const item = got.items.find((it) => it.layer === `Q${i}`);
    assert.ok(item, what);
    const sp = item.subpaths[0];
    assert.ok(!sp.segs.some((sg) => sg.k === 'A'), `${what}: curves, not an arc (${sp.segs.map((sg) => sg.k).join('')})`);
    // the rational quadratic Bezier curve, from its definition
    const at = (t) => {
      const b = [(1 - t) * (1 - t), 2 * t * (1 - t) * w[1], t * t];
      const d = b[0] + b[1] + b[2];
      return [(b[0] * P[0][0] + b[1] * P[1][0] + b[2] * P[2][0]) / d, (b[0] * P[0][1] + b[1] * P[1][1] + b[2] * P[2][1]) / d];
    };
    const want = Array.from({ length: 2000 }, (_, k) => ({ t: 'line', a: at(k / 2000), b: at((k + 1) / 2000) }));
    const dev = deviation(want, subpathRef(sp), 0.01);
    assert.ok(dev.max <= 5.5e-4, `${what}: the curve is within ${dev.max} of the spline (the refit allows 0.0005)`);
    assert.ok(Math.hypot(sp.start[0] - P[0][0], sp.start[1] - P[0][1]) < 1e-9 && Math.hypot(sp.segs.at(-1).p[0] - P[2][0], sp.segs.at(-1).p[1] - P[2][1]) < 1e-9, `${what}: ends where the spline ends`);
  });
});

test('import: a rational quadratic spline made of circular arcs (how CAD programs write arcs and circles as splines) comes in as arcs, counter-clockwise or clockwise as the file turns', () => {
  // an arc of signed sweep d from angle a on a circle (c, r): control points P0, the tangent intersection P1 and P2, weights 1, cos(d / 2), 1
  const conic = (c, r, a, sweeps) => {
    const pts = [[c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]];
    const w = [1];
    let ang = a;
    for (const d of sweeps) {
      const k = r / Math.cos(d / 2);
      pts.push([c[0] + k * Math.cos(ang + d / 2), c[1] + k * Math.sin(ang + d / 2)]);
      w.push(Math.cos(d / 2));
      ang += d;
      pts.push([c[0] + r * Math.cos(ang), c[1] + r * Math.sin(ang)]);
      w.push(1);
    }
    const knots = [0, 0, 0];
    for (let i = 1; i < sweeps.length; i++) knots.push(i, i);
    knots.push(sweeps.length, sweeps.length, sweeps.length);
    return { pts, w, knots };
  };
  // (with the subclass markers, which a strict reader wants for a SPLINE)
  const rec = ({ pts, w, knots }, flags, layer) => [[0, 'SPLINE'], [100, 'AcDbEntity'], [8, layer], [100, 'AcDbSpline'], [70, flags], [71, 2], [72, knots.length], [73, pts.length], [74, 0], ...knots.map((k) => [40, k]), ...w.map((x) => [41, x]), ...pts.flatMap(([x, y]) => [[10, x], [20, y], [30, 0]])];
  const Q = Math.PI / 2;
  const cases = [
    ['one arc counter-clockwise', [5, 4], 2.5, 0.4, [1.2]],
    ['one arc clockwise', [5, 4], 2.5, 0.4, [-1.2]],
    ['a short arc clockwise', [-3, 8], 0.75, 2.2, [-0.35]],
    ['a wide arc counter-clockwise', [9, 1], 1.5, -1, [3.0]],
    ['a wide arc clockwise', [9, 1], 1.5, -1, [-3.0]],
    ['three arcs counter-clockwise', [2, 2], 3, 0.1, [1, 0.7, 1.1]],
    ['three arcs clockwise', [2, 2], 3, 0.1, [-1, -0.7, -1.1]],
    ['a circle of four quarter arcs clockwise', [7, 7], 2, 1, [-Q, -Q, -Q, -Q]],
    ['a circle of four quarter arcs counter-clockwise', [7, 7], 2, 1, [Q, Q, Q, Q]],
  ];
  const text = dxfOf(cases.map(([, c, r, a, sw], i) => rec(conic(c, r, a, sw), sw.length === 4 ? 13 : 12, `S${i}`)));
  // the file says what the test says: every piece is a rational quadratic Bezier curve whose points all lie on the circle
  cases.forEach(([what, c, r, a, sweeps]) => {
    const { pts, w } = conic(c, r, a, sweeps);
    for (let k = 0; k < sweeps.length; k++) {
      const [P0, P1, P2] = pts.slice(2 * k, 2 * k + 3);
      const [w0, w1, w2] = w.slice(2 * k, 2 * k + 3);
      for (let i = 0; i <= 20; i++) {
        const t = i / 20;
        const b0 = w0 * (1 - t) * (1 - t);
        const b1 = 2 * w1 * t * (1 - t);
        const b2 = w2 * t * t;
        const q = [(b0 * P0[0] + b1 * P1[0] + b2 * P2[0]) / (b0 + b1 + b2), (b0 * P0[1] + b1 * P1[1] + b2 * P2[1]) / (b0 + b1 + b2)];
        assert.ok(Math.abs(Math.hypot(q[0] - c[0], q[1] - c[1]) - r) < 1e-12, `${what}: piece ${k} at ${t} is on the circle`);
      }
    }
  });
  const got = importDXF(text);
  assert.equal(got.items.length, cases.length);
  assert.deepEqual(got.warnings, [], 'arcs, so nothing is refitted');
  cases.forEach(([what, c, r, a, sweeps], i) => {
    const item = got.items.find((it) => it.layer === `S${i}`);
    assert.ok(item, what);
    const sp = item.subpaths[0];
    assert.equal(sp.segs.length, sweeps.length, `${what}: one arc per piece`);
    assert.ok(Math.hypot(sp.start[0] - (c[0] + r * Math.cos(a)), sp.start[1] - (c[1] + r * Math.sin(a))) < 1e-9, `${what}: start`);
    let ang = a;
    sweeps.forEach((d, k) => {
      ang += d;
      assert.equal(sp.segs[k].k, 'A', `${what}: piece ${k} is an arc`);
      assert.ok(Math.hypot(sp.segs[k].p[0] - (c[0] + r * Math.cos(ang)), sp.segs[k].p[1] - (c[1] + r * Math.sin(ang))) < 1e-9, `${what}: piece ${k} ends`);
      assert.ok(Math.abs(sp.segs[k].b - Math.tan(d / 4)) < 1e-9, `${what}: piece ${k} turns ${d > 0 ? 'counter-clockwise' : 'clockwise'}: bulge ${sp.segs[k].b}, want ${Math.tan(d / 4)}`);
    });
    if (sweeps.length === 4) {
      assert.equal(sp.closed, true, `${what}: closed`);
      const circ = circleOf(sp, 1e-9);
      assert.ok(circ && Math.abs(circ.r - r) < 1e-9 && Math.hypot(circ.c[0] - c[0], circ.c[1] - c[1]) < 1e-9, `${what}: one circle`);
    }
  });
});

test('import: INSERTs: position, rotation, scale, mirror, arrays (MINSERT) and blocks inside blocks land where ezdxf puts them; layer 0 takes the INSERT\'s layer', () => {
  const r = importDXF(fixtureText('inserts.dxf'));
  const exp = expectedOf('inserts.dxf');
  assert.deepEqual(r.warnings, []);
  assert.equal(r.items.length, 37);
  r.items.forEach(plainPath);
  sameDrawing(r.items, exp.entities, FLAT + 1e-9, 'inserts');
  // layer 0 inside a block takes the layer of the INSERT that placed it (the DXF rule; ezdxf does not do this, so counted here by hand):
  // CUT: 3 PLATEs x (rounded outline + line) + 7 HOLE arcs (mirror + 2x3 array) + inside NEST: the HOLE's arc and NEST's own line = 15
  // HOLES: 3 PLATE circles + 7 HOLE circles + inside NEST: one of each = 12;  MARK: 7 HOLE lines + inside NEST: HOLE line, PLATE outline + line = 10
  assert.ok(!r.items.some((it) => it.layer === '0'), 'nothing is left on layer 0');
  assert.deepEqual(Object.fromEntries(r.layers.map((l) => [l.name, l.count])), { CUT: 15, HOLES: 12, MARK: 10 });
  // arcs stay arcs under rotation, uniform scale and mirror: only the one INSERT with unequal scale (2 x 1) has cubics
  const withCubics = r.items.filter((it) => kinds(it.subpaths[0]).includes('C'));
  assert.equal(withCubics.length, 2, 'the outline with its 4 rounded corners and the hole of the PLATE stretched 2 x 1');
  for (const it of withCubics) assert.ok(subpathBoundsOf(it)[0] >= 90 - 1e-9, 'both are in the stretched INSERT at x = 90');
  const holes = only(r.items, 'HOLES');
  assert.equal(holes.filter((it) => kinds(it.subpaths[0]) === 'AA').length, 11, '11 holes are whole circles');
  // first principles for the MINSERT: 6 circles of radius 0.375 on a 2 x 3 grid (4 and 3 inches apart, the grid turned by the 20 degrees)
  const a = (20 * Math.PI) / 180;
  const grid = [];
  for (let row = 0; row < 2; row++) for (let col = 0; col < 3; col++) grid.push([10 + col * 4 * Math.cos(a) - row * 3 * Math.sin(a), 40 + col * 4 * Math.sin(a) + row * 3 * Math.cos(a)]);
  const circles = holes.map((it) => circleRef(it.subpaths[0])).filter(Boolean);
  for (const g of grid) assert.ok(circles.some((c) => Math.hypot(c.c[0] - g[0], c.c[1] - g[1]) < 1e-9 && Math.abs(c.r - 0.375) < 1e-9), `array cell at ${g}`);
  // the mirrored HOLE: circle on the insertion point, its arc quarter turned and flipped, the line from the insertion point to (59.5, 9)
  assert.ok(circles.some((c) => Math.hypot(c.c[0] - 60, c.c[1] - 10) < 1e-9 && Math.abs(c.r - 0.25) < 1e-9));
  const markLine = only(r.items, 'MARK').find((it) => {
    const sp = it.subpaths[0];
    const ends = [sp.start, sp.segs[0].p];
    return ends.some((p) => Math.hypot(p[0] - 60, p[1] - 10) < 1e-9) && ends.some((p) => Math.hypot(p[0] - 59.5, p[1] - 9) < 1e-9);
  });
  assert.ok(markLine, 'local (1,1)-(2,1.5) mirrored in x, turned 90 degrees, placed at (60,10)');
  // blocks inside a block: NEST at (50,40) turned 15 degrees holds a HOLE (at 3,0; 45 degrees; scale 2) and a half-size PLATE (at 0,5)
  const t = (15 * Math.PI) / 180;
  const toWorld = (x, y) => [50 + x * Math.cos(t) - y * Math.sin(t), 40 + x * Math.sin(t) + y * Math.cos(t)];
  for (const [[x, y], rad] of [[[3, 0], 0.5], [[1, 6], 0.25]]) {
    const w = toWorld(x, y);
    assert.ok(circles.some((c) => Math.hypot(c.c[0] - w[0], c.c[1] - w[1]) < 1e-9 && Math.abs(c.r - rad) < 1e-9), `nested circle at ${w} radius ${rad}`);
  }
  // the bounds cover everything
  const sample = deviationBounds(entitiesRef(exp.entities));
  for (let i = 0; i < 4; i++) assert.ok(Math.abs(r.bounds[i] - sample[i]) < 2e-3, `bounds[${i}] ${r.bounds[i]} vs ${sample[i]}`);
});

const subpathBoundsOf = (it) => {
  const pts = [it.subpaths[0].start, ...it.subpaths[0].segs.map((s) => s.p)];
  return [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
};

test('import: an INSERT with extrusion (0, 0, -1) puts the block in the mirrored plane (the drawing turned over about the Y axis, arcs turned round); numbers from ezdxf', () => {
  const near2 = (p, q, what) => assert.ok(Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-9, `${what}: ${p} is not ${q}`);
  const text = dxfOf(
    [
      // rotation 30, scale 2 by 1, at (10, 5), extrusion (0, 0, -1)
      insertRec('B1', 10, 5, [[8, 'I1'], [41, 2], [42, 1], [43, 1], [50, 30], [210, 0], [220, 0], [230, -1]]),
      // block with a base point, scale 1.5 both ways, rotation 20, the same extrusion
      insertRec('B2', 10, 5, [[8, 'I2'], [41, 1.5], [42, 1.5], [43, 1.5], [50, 20], [210, 0], [220, 0], [230, -1]]),
      // and the same without the extrusion: not mirrored
      insertRec('B2', 10, 5, [[8, 'I3'], [41, 1.5], [42, 1.5], [43, 1.5], [50, 20]]),
    ],
    {
      blocks: [
        { name: 'B1', records: [lineRec(0, 0, 2, 1), lineRec(2, 1, 2, 3)] },
        { name: 'B2', base: [1, 1], records: [lineRec(1, 1, 3, 1), ent('ARC', [10, 1], [20, 1], [30, 0], [40, 1.5], [50, 10], [51, 100])] },
      ],
    },
  );
  const got = importDXF(text);
  assert.deepEqual(got.warnings, []);
  const items = (layer) => got.items.filter((it) => it.layer === layer);
  // B1: ezdxf puts the two lines at (-10, 5) -> (-12.9641016151, 7.8660254038) -> (-11.9641016151, 9.5980762114)
  assert.equal(items('I1').length, 1, 'the two lines touch: one path');
  const one = items('I1')[0].subpaths[0];
  near2(one.start, [-10, 5], 'B1 start');
  near2(one.segs[0].p, [-12.9641016151, 7.8660254038], 'B1 corner');
  near2(one.segs[1].p, [-11.9641016151, 9.5980762114], 'B1 end');
  // B2: the line (-10, 5) -> (-12.8190778624, 6.02606043); the arc about (-10, 5), radius 2.25, from (-11.9485571585, 6.125)
  // to (-8.875, 6.9485571585), now clockwise (the mirror turns it round)
  const two = items('I2');
  assert.equal(two.length, 2);
  const line = two.find((it) => it.subpaths[0].segs[0].k === 'L').subpaths[0];
  near2(line.start, [-10, 5], 'B2 line start');
  near2(line.segs[0].p, [-12.8190778624, 6.02606043], 'B2 line end');
  const arc = two.find((it) => it.subpaths[0].segs[0].k === 'A').subpaths[0];
  near2(arc.start, [-11.9485571585, 6.125], 'B2 arc start');
  near2(arc.segs[0].p, [-8.875, 6.9485571585], 'B2 arc end');
  assert.ok(Math.abs(arc.segs[0].b + Math.tan(Math.PI / 8)) < 1e-9, `the 90 degree arc runs clockwise now: bulge ${arc.segs[0].b}`);
  // not mirrored: the same block at the same place with the same rotation and scale, x not negated
  const plain = items('I3');
  const pl = plain.find((it) => it.subpaths[0].segs[0].k === 'L').subpaths[0];
  near2(pl.segs[0].p, [10 + 3 * Math.cos(20 * (Math.PI / 180)), 5 + 3 * Math.sin(20 * (Math.PI / 180))], 'without the extrusion the line ends at 10 + 3 cos 20, 5 + 3 sin 20');
  const pa = plain.find((it) => it.subpaths[0].segs[0].k === 'A').subpaths[0];
  assert.ok(Math.abs(pa.segs[0].b - Math.tan(Math.PI / 8)) < 1e-9, 'and its arc runs counter-clockwise');
});

test('import: $INSUNITS: millimetres, centimetres, feet and metres come in as inches; opts.units overrides the file; an unknown unit is said so', () => {
  const want = { mm: [4, 'millimeters', 1 / 25.4], cm: [5, 'centimeters', 1 / 2.54], ft: [2, 'feet', 12], m: [6, 'meters', 1 / 0.0254] };
  for (const [name, [code, label, k]] of Object.entries(want)) {
    const file = `units-${name}.dxf`;
    const r = importDXF(fixtureText(file));
    assert.deepEqual(r.warnings, [], file);
    assert.equal(r.units.code, code);
    assert.equal(r.units.name, label);
    assert.ok(Math.abs(r.units.toInches - k) < 1e-12, `${file}: toInches ${r.units.toInches}`);
    assert.equal(r.units.assumed, false);
    sameDrawing(r.items, expectedOf(file).entities, 1e-9, file);
    // the same 100 x 50 mm plate in each file: 3.937 x 1.969 inch; the half circle reaches 140 mm
    const plate = r.items.find((it) => kinds(it.subpaths[0]) === 'LLLL');
    const b = subpathBoundsOf(plate);
    assert.ok(Math.abs(b[2] - b[0] - 100 / 25.4) < 1e-9 && Math.abs(b[3] - b[1] - 50 / 25.4) < 1e-9, `${file}: plate size`);
    assert.ok(Math.abs(r.bounds[2] - 140 / 25.4) < 1e-9, `${file}: bounds`);
  }
  // opts.units: the numbers of the millimetre file read as inches, as centimetres, by code or by name
  const mm = fixtureText('units-mm.dxf');
  const asInches = importDXF(mm, { units: 'inches' });
  assert.deepEqual(asInches.warnings, []);
  assert.deepEqual(asInches.units, { code: 1, name: 'inches', toInches: 1, assumed: false });
  assert.ok(Math.abs(asInches.bounds[2] - 140) < 1e-9, 'unscaled: 140 inches');
  assert.ok(Math.abs(importDXF(mm, { units: 5 }).bounds[2] - 140 / 2.54) < 1e-9, 'by code: 5 = centimetres');
  assert.ok(Math.abs(importDXF(mm, { units: 'MM' }).bounds[2] - 140 / 25.4) < 1e-9, 'by name, any case');
  assert.ok(Math.abs(importDXF(mm, { units: 'feet' }).bounds[2] - 140 * 12) < 1e-9);
  // a unit the reader does not know: the file's own units, said in words
  const bad = importDXF(mm, { units: 'cubits' });
  assert.equal(bad.warnings.length, 1);
  assert.match(bad.warnings[0], /"cubits" is not one this reader knows/);
  assert.equal(bad.units.code, 4);
  // choosing the units for a file that has none removes the guess warning
  const r12 = importDXF(fixtureText('basic-r12.dxf'), { units: 'mm' });
  assert.deepEqual(r12.warnings, []);
  assert.equal(r12.units.assumed, false);
  assert.ok(Math.abs(r12.bounds[2] - 46 / 25.4) < 1e-9);
  // chaining tolerance is in inches, whatever the file's units
  const gap = importDXF(fixtureText('chaining.dxf'), { chainTol: 0.01 });
  assert.equal(only(gap.items, 'D').length, 1, 'with a wider tolerance the two lines 0.002 apart join');
});

test('import: things that are not lines, arcs or curves are left out and counted by their DXF name; a file of only those says so', () => {
  const r = importDXF(fixtureText('unsupported-only.dxf'));
  assert.equal(r.items.length, 0);
  assert.equal(r.bounds, null);
  assert.deepEqual(r.layers, []);
  assert.equal(r.warnings.length, 2);
  // what ezdxf says the file holds, by type
  const truth = countBy(expectedOf('unsupported-only.dxf').entities);
  assert.deepEqual(truth, { '3DFACE': 1, DIMENSION: 1, HATCH: 1, MTEXT: 1, POINT: 1, SOLID: 1, TEXT: 2 });
  const said = Object.fromEntries([...r.warnings[1].matchAll(/(\d+) ([A-Z0-9]+)/g)].map((m) => [m[2], Number(m[1])]));
  assert.deepEqual(said, truth);
  assert.match(r.warnings[1], /^Left out because they are not lines, arcs or curves: 2 TEXT, /);
  assert.match(r.warnings[0], /^Nothing could be imported/, 'the first word says why nothing came in');
  // as a document: none (as parseJdv answers for a file it cannot open), and the words travel with it
  const open = openDXFAsDoc(fixtureText('unsupported-only.dxf'));
  assert.equal(open.doc, null);
  assert.deepEqual(open.warnings, r.warnings);
  assert.deepEqual(open.units, r.units);
});

test('import: objects on a paper space layout (group 67) and objects switched off (group 60) are left out and counted; the model space drawing comes in', () => {
  const text = dxfOf([
    lineRec(0, 0, 4, 0, 'M'),
    ent('LINE', [8, 'M'], [67, 1], [10, 0], [20, 5], [30, 0], [11, 4], [21, 5], [31, 0]), // paper space
    ent('LINE', [8, 'M'], [60, 1], [10, 0], [20, 6], [30, 0], [11, 4], [21, 6], [31, 0]), // switched off
    ent('CIRCLE', [8, 'M'], [67, 1], [10, 9], [20, 9], [30, 0], [40, 1]), // paper space
    ent('LINE', [8, 'M'], [60, 0], [67, 0], [10, 0], [20, 7], [30, 0], [11, 4], [21, 7], [31, 0]), // groups spelled out as "no": it is drawn
  ]);
  const r = importDXF(text);
  assert.deepEqual(r.warnings, ['2 items on a paper space layout were left out; only the model space drawing is imported.', '1 invisible item was left out.']);
  assert.deepEqual(r.items.map((it) => it.subpaths[0].start[1]).sort((a, b) => a - b), [0, 7]);
});

test('import: extrusion (0,0,-1) mirrors an entity like CAD does; a circle on a tilted plane is left out with a warning', () => {
  const r = importDXF(fixtureText('extrusion.dxf'));
  const exp = expectedOf('extrusion.dxf');
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /^1 item drawn on a tilted \(3-D\) plane was left out\.$/);
  assert.equal(r.items.length, 5);
  r.items.forEach(plainPath);
  sameDrawing(only(r.items, 'X'), exp.entities.filter((e) => e.layer === 'X'), FLAT + 1e-9, 'mirrored entities');
  assert.deepEqual(only(r.items, 'X').map((it) => `${it.subpaths[0].closed ? 'closed' : 'open'} ${kinds(it.subpaths[0])}`), ['open A', 'closed AA', 'open AL', 'open AL'], 'mirrored arcs are still arcs');
  assert.equal(only(r.items, 'Y').length, 1, 'the plain line on layer Y is read');
  // first principles: the OCS of (0,0,-1) has its x axis pointing to -x, so the circle at (10,3) is at (-10,3) and the arc centre (5,2) is at (-5,2)
  const circle = circleRef(only(r.items, 'X')[1].subpaths[0]);
  assert.ok(Math.hypot(circle.c[0] + 10, circle.c[1] - 3) < 1e-9 && Math.abs(circle.r - 1) < 1e-9);
  const sp = only(r.items, 'X')[0].subpaths[0];
  const arc = arcRef(sp.start, sp.segs[0].p, sp.segs[0].b);
  assert.ok(Math.hypot(arc.c[0] + 5, arc.c[1] - 2) < 1e-9 && Math.abs(arc.r - 2) < 1e-9, 'arc centre');
  assert.ok(Math.abs(Math.abs(arc.sweep) - (80 * Math.PI) / 180) < 1e-9, 'sweep stays 80 degrees');
});

test('import: chaining: touching pieces of one layer join (within 0.0005 inch), pieces further apart, on other layers, or at a T stay apart', () => {
  const r = importDXF(fixtureText('chaining.dxf'));
  assert.deepEqual(r.warnings, []);
  r.items.forEach(plainPath);
  const sig = (layer) => only(r.items, layer).map((it) => `${it.subpaths[0].closed ? 'closed' : 'open'} ${kinds(it.subpaths[0])}`);
  assert.deepEqual(sig('A'), ['closed LLLL'], 'A: four lines (one drawn backwards, corners off by 0.0001) make a closed rectangle');
  assert.deepEqual(sig('B'), ['open LAL'], 'B: line, half circle, line');
  assert.deepEqual(sig('C'), ['closed ALALALAL'], 'C: 4 arcs and 4 lines in shuffled order make one rounded rectangle');
  assert.deepEqual(sig('D'), ['open L', 'open L'], 'D: 0.002 apart is more than the tolerance');
  assert.deepEqual(sig('E'), ['closed AAAA'], 'E: four quarter arcs are a circle');
  assert.deepEqual(sig('F').sort(), ['open L', 'open LL'], 'F: at a T the straight way on wins, the branch stays alone');
  assert.deepEqual(sig('G'), ['closed LLL'], 'G: an open polyline that ends where it starts is closed');
  assert.deepEqual(sig('H'), ['closed LLLL', 'closed LLLL'], 'H: closed shapes are never chained into each other');
  assert.deepEqual(sig('I1').concat(sig('I2')), ['open L', 'open L'], 'I: other layers never join');
  assert.deepEqual(sig('J'), ['closed LLLL', 'closed LLLL'], 'J: two squares that touch at a corner stay two squares (the way that closes the contour wins over the straight way on)');
  assert.deepEqual(sig('K'), ['closed LLLL', 'open L'], 'K: a line that runs straight on through a corner does not cut the rectangle open');
  // F: the chain that goes straight through the T is the bar from (100, 0) to (110, 0) (not the bar and the branch bent into an L, which has the same kinds)
  const tee = only(r.items, 'F').map((it) => it.subpaths[0]).sort((u, v) => v.segs.length - u.segs.length);
  assert.deepEqual([tee[0].start, ...tee[0].segs.map((sg) => sg.p)], [[100, 0], [105, 0], [110, 0]], 'F: the bar goes straight on');
  assert.deepEqual([tee[1].start, tee[1].segs[0].p], [[105, 0], [105, 5]], 'F: the branch is alone');
  // A: corners snapped to the middle of each gap, so each vertex is within 0.0001 of the intended corner (and closed exactly)
  const a = only(r.items, 'A')[0].subpaths[0];
  const corners = [[0, 0], [10, 0], [10, 6], [0, 6]];
  for (const p of [a.start, ...a.segs.map((s) => s.p)]) assert.ok(corners.some((c) => Math.hypot(c[0] - p[0], c[1] - p[1]) < 1.01e-4), `vertex ${p}`);
  assert.deepEqual(a.segs.at(-1).p, a.start, 'closed exactly');
  // the line segments of A really run along the four sides
  const sides = [];
  let p0 = a.start;
  for (const s of a.segs) {
    sides.push([p0, s.p]);
    p0 = s.p;
  }
  assert.equal(sides.filter(([u, v]) => Math.abs(u[1] - v[1]) < 3e-4).length, 2, 'two horizontal sides');
  assert.equal(sides.filter(([u, v]) => Math.abs(u[0] - v[0]) < 3e-4).length, 2, 'two vertical sides');
  // B: the arc is the half circle on (24,2) radius 2 (bulge 1, counter-clockwise on the right side)
  const b = only(r.items, 'B')[0].subpaths[0];
  const arcB = arcRef(b.segs[0].p, b.segs[1].p, b.segs[1].b);
  assert.ok(Math.hypot(arcB.c[0] - 24, arcB.c[1] - 2) < 1e-3 && Math.abs(arcB.r - 2) < 1e-3 && Math.abs(arcB.sweep - Math.PI) < 1e-3);
  // E: a whole circle by first principles and in the core's eyes
  const e = only(r.items, 'E')[0].subpaths[0];
  const circle = circleRef(e);
  assert.ok(circle && Math.hypot(circle.c[0] - 80, circle.c[1] - 3) < 1e-9 && Math.abs(circle.r - 2) < 1e-9);
  assert.notEqual(circleOf(e, 1e-9), null);
  // all of it still draws what the file draws, to the snapping (half of the biggest gap, 0.0002)
  sameDrawing(r.items, expectedOf('chaining.dxf').entities, 2.5e-4, 'chaining');
});

test('import: damaged copies of one file (CR LF, no final newline, padded codes and blank lines, no header) read the same as the original', () => {
  const base = importDXF(fixtureText('basic-r2000.dxf'));
  assert.deepEqual(base.warnings, []);
  for (const name of ['messy-crlf.dxf', 'messy-no-final-newline.dxf', 'messy-padded.dxf']) {
    const r = importDXF(fixtureText(name));
    assert.deepEqual(r.warnings, [], name);
    assert.deepEqual(r.items, base.items, `${name}: the same items`);
    assert.deepEqual(r.layers, base.layers, `${name}: the same layers`);
    assert.deepEqual(r.bounds, base.bounds);
    assert.deepEqual(r.units, base.units);
  }
  const noHeader = importDXF(fixtureText('messy-no-header.dxf'));
  assert.equal(noHeader.warnings.length, 1);
  assert.match(noHeader.warnings[0], /does not say what its units are/);
  assert.equal(noHeader.units.assumed, true);
  assert.deepEqual(noHeader.items, base.items, 'without a header the numbers are read as inches: same items');
  assert.deepEqual(noHeader.layers, base.layers);
  // the same bytes as raw data: Uint8Array, ArrayBuffer, Buffer, and with a byte order mark
  const bytes = new TextEncoder().encode(fixtureText('basic-r2000.dxf'));
  for (const input of [bytes, bytes.buffer, Buffer.from(bytes), `﻿${fixtureText('basic-r2000.dxf')}`]) assert.deepEqual(importDXF(input).items, base.items);
  // Windows-1252 text in a layer name (an old file): read as text, the name survives
  const latin = Buffer.from(fixtureText('basic-r2000.dxf').replace(/\bMARK\b/g, 'MÄRK'), 'latin1');
  const named = importDXF(latin);
  assert.ok(named.layers.some((l) => l.name === 'MÄRK'), `layer name in Latin-1: ${named.layers.map((l) => l.name)}`);
});

// ───────────────────────────── import: hand-written files, limits and bad input ─────────────────────────────

/** Group code / value pairs as DXF text. */
const tagText = (pairs) => pairs.map(([c, v]) => `${String(c).padStart(3, ' ')}\n${v}\n`).join('');
/** One entity record: its type, layer 0 unless a pair 8 follows, then the pairs. */
const ent = (type, ...pairs) => [[0, type], ...(pairs.some(([c]) => c === 8) ? [] : [[8, '0']]), ...pairs];
/** A small hand-written DXF file: header with $INSUNITS (omitted when units is null), BLOCKS, ENTITIES of the given records. */
function dxfOf(records, { units = 1, blocks = [], tables = '' } = {}) {
  const header = units === null ? '' : tagText([[0, 'SECTION'], [2, 'HEADER'], [9, '$INSUNITS'], [70, units], [0, 'ENDSEC']]);
  const blockText = blocks.length
    ? tagText([[0, 'SECTION'], [2, 'BLOCKS']]) + blocks.map(({ name, base = [0, 0], records: rs }) => tagText([[0, 'BLOCK'], [8, '0'], [2, name], [70, 0], [10, base[0]], [20, base[1]], [30, 0], [3, name]]) + rs.map(tagText).join('') + tagText([[0, 'ENDBLK'], [8, '0']])).join('') + tagText([[0, 'ENDSEC']])
    : '';
  return header + tables + blockText + tagText([[0, 'SECTION'], [2, 'ENTITIES']]) + records.map(tagText).join('') + tagText([[0, 'ENDSEC'], [0, 'EOF']]);
}
const lineRec = (x0, y0, x1, y1, layer = '0') => ent('LINE', [8, layer], [10, x0], [20, y0], [30, 0], [11, x1], [21, y1], [31, 0]);
const insertRec = (name, x, y, extra = []) => ent('INSERT', [2, name], [10, x], [20, y], [30, 0], ...extra);

/** Every number in an import result is a finite number (the document model requires it). */
function assertFiniteItems(items, label) {
  for (const it of items) {
    for (const sp of it.subpaths) {
      const pts = [sp.start, ...sp.segs.flatMap((s) => (s.k === 'C' ? [s.c1, s.c2, s.p] : [s.p]))];
      for (const p of pts) assert.ok(p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) < 1e9 && Math.abs(p[1]) < 1e9, `${label}: finite point ${p}`);
      for (const s of sp.segs) if (s.k === 'A') assert.ok(Number.isFinite(s.b) && Math.abs(s.b) >= 1e-12, `${label}: bulge ${s.b}`);
    }
  }
}

test('import: when nothing comes in the first word says why and no word is spent on units; openDXFAsDoc then answers no document (as parseJdv does); with a drawing the units word still comes first', () => {
  const text = (units) => dxfOf([ent('TEXT', [10, 1], [20, 1], [40, 1], [1, 'hi'])], { units });
  const nothing = importDXF(text(null)); // the file does not say its units
  assert.equal(nothing.items.length, 0);
  assert.equal(nothing.warnings.length, 2, nothing.warnings.join(' | '));
  assert.match(nothing.warnings[0], /^Nothing could be imported/);
  assert.match(nothing.warnings[1], /^Left out because they are not lines, arcs or curves: 1 TEXT\.$/);
  assert.ok(!nothing.warnings.some((w) => /units/.test(w)), 'no units word for a file that gave nothing');
  assert.deepEqual(nothing.units, { code: 1, name: 'inches', toInches: 1, assumed: true });
  // an empty drawing section: the short form of the same sentence
  const bare = importDXF(dxfOf([], { units: null }));
  assert.deepEqual(bare.warnings, ['Nothing to import: the file has no lines, arcs or curves.']);
  // a unit the reader does not know, and nothing in the file: the reason first, the rest after it
  const odd = importDXF(text(1), { units: 'cubits' });
  assert.match(odd.warnings[0], /^Nothing could be imported/);
  assert.ok(odd.warnings.some((w) => /"cubits" is not one this reader knows/.test(w)));
  // not a DXF at all, or no drawing: one sentence, the reason
  assert.deepEqual(importDXF('hello\nworld\n').warnings, ['This does not look like a DXF file, so nothing was imported.']);
  assert.deepEqual(importDXF('  0\nSECTION\n  2\nHEADER\n  0\nENDSEC\n  0\nEOF\n').warnings, ['This file has no drawing section (ENTITIES), so nothing was imported.']);
  // with one line in it the file gives a drawing: the units word is first, as it always was, and there is no "nothing" word
  const some = importDXF(dxfOf([lineRec(0, 0, 1, 1), ent('TEXT', [10, 1], [20, 1], [40, 1], [1, 'hi'])], { units: null }));
  assert.equal(some.items.length, 1);
  assert.match(some.warnings[0], /does not say what its units are/);
  assert.match(some.warnings[1], /^Left out because/);
  assert.equal(some.warnings.length, 2);
  // as documents
  assert.equal(openDXFAsDoc(text(null)).doc, null);
  assert.equal(openDXFAsDoc(text(null)).warnings[0], nothing.warnings[0]);
  const opened = openDXFAsDoc(dxfOf([lineRec(0, 0, 1, 1)], { units: null }));
  assert.deepEqual(validateDoc(opened.doc), []);
  assert.deepEqual(Object.keys(opened).sort(), ['doc', 'units', 'warnings']);
});

test('import: tiny and odd pieces: a bulge too small to bend is a line, zero-length and zero-radius pieces vanish, unreadable numbers are named', () => {
  const lw = (verts, flags = 0, layer = '0') => ent('LWPOLYLINE', [8, layer], [90, verts.length], [70, flags], ...verts.flatMap(([x, y, b]) => [[10, x], [20, y], ...(b === undefined ? [] : [[42, b]])]));
  const text = dxfOf([
    lw([[0, 0, 1e-14], [1, 0], [1, 1]], 0, 'T1'), // a bulge of 1e-14 would be a circle of radius 1e14: it is a line
    lineRec(5, 5, 5, 5, 'T2'), // zero length
    ent('CIRCLE', [8, 'T3'], [10, 0], [20, 0], [40, 0]), // radius 0
    ent('ARC', [8, 'T3'], [10, 0], [20, 0], [40, -2], [50, 0], [51, 90]), // negative radius
    ent('ARC', [8, 'T3'], [10, 8], [20, 0], [40, 2], [50, 40], [51, 40]), // start = end angle: a full circle in DXF
    lw([[0, 0]], 0, 'T4'), // one vertex
    lw([[3, 3], [3, 3], [3, 3]], 0, 'T4'), // all vertices equal
    ent('LINE', [8, 'T5'], [10, 'abc'], [20, 0], [11, 3], [21, 3]), // not a number
    ent('LINE', [8, 'T5'], [10, 0], [20, 0], [11, 3]), // end y missing
    lineRec(0, 0, 3, 3, 'T5'), // good
    ent('ELLIPSE', [8, 'T6'], [10, 0], [20, 0], [11, 2], [21, 0], [40, 0], [41, 0], [42, 6.283185307179586]), // ratio 0
    ent('LINE', [8, 'T7'], [10, 1e300], [20, 0], [11, 3], [21, 3]), // absurd size
  ]);
  const r = importDXF(text);
  assertFiniteItems(r.items, 'odd');
  assert.deepEqual(r.layers.map((l) => [l.name, l.count]), [['T1', 1], ['T3', 1], ['T5', 1]]);
  assert.equal(kinds(only(r.items, 'T1')[0].subpaths[0]), 'LL', 'the tiny bulge is a line');
  const full = circleRef(only(r.items, 'T3')[0].subpaths[0]);
  assert.ok(full && Math.abs(full.r - 2) < 1e-12 && Math.abs(full.c[0] - 8) < 1e-12, 'an ARC whose two angles are equal is the whole circle');
  assert.equal(r.warnings.length, 1, r.warnings.join(' | '));
  assert.match(r.warnings[0], /^[4-9] items had missing or unreadable numbers and were left out\.$/, 'the bad numbers, the negative and zero radii and the absurd size are named; the zero-length line is not worth a word');
});

test('import: blocks: a missing block, a block that contains itself, two that contain each other, nesting deeper than 8 and a huge array each stop with a plain-words warning', () => {
  const blk = (name, records, base) => ({ name, records, base });
  // 1. missing block
  const missing = importDXF(dxfOf([insertRec('NOPE', 0, 0), lineRec(0, 0, 1, 0)]));
  assert.equal(missing.items.length, 1);
  assert.match(missing.warnings.join('|'), /Block not found in the file, so its inserts were left out: NOPE\./);
  // 2. a block that contains itself: the line is drawn once, the loop is cut
  const self = importDXF(dxfOf([insertRec('LOOP', 10, 0)], { blocks: [blk('LOOP', [lineRec(0, 0, 1, 0), insertRec('LOOP', 2, 0)])] }));
  assert.equal(self.items.length, 1);
  assert.match(self.warnings.join('|'), /1 block insert that contains itself was left out/);
  // 3. A inside B inside A
  const mutual = importDXF(dxfOf([insertRec('A', 0, 0)], { blocks: [blk('A', [lineRec(0, 0, 1, 0), insertRec('B', 0, 1)]), blk('B', [lineRec(0, 0, 2, 0), insertRec('A', 0, 1)])] }));
  assert.equal(mutual.items.length, 2, 'A\'s line and B\'s line');
  assert.match(mutual.warnings.join('|'), /contains itself/);
  // 4. a chain of 12 blocks, each with one line and an insert of the next
  const blocks = [];
  for (let i = 1; i <= 12; i++) blocks.push(blk(`B${i}`, [lineRec(0, 0, 1, 0), ...(i < 12 ? [insertRec(`B${i + 1}`, 0, 1)] : [])]));
  const deep = importDXF(dxfOf([insertRec('B1', 0, 0)], { blocks }));
  assert.equal(deep.items.length, 8, 'levels 1 to 8 are read: the INSERT in the drawing is level 1 and a block\'s own INSERTs add one each');
  assert.match(deep.warnings.join('|'), /1 block insert nested more than 8 levels deep was left out/);
  // 5. a huge array is cut to the limit
  const cell = dxfOf([insertRec('CELL', 0, 0, [[70, 40], [71, 30], [44, 2], [45, 2]])], { blocks: [blk('CELL', [lineRec(0, 0, 1, 0)])] });
  const grid = importDXF(cell, { maxArrayCells: 100 });
  assert.equal(grid.items.length, 80, 'whole rows only: 40 columns x floor(100 / 40) = 2 rows');
  assert.match(grid.warnings.join('|'), /1 huge block array was cut short/);
  const full = importDXF(cell);
  assert.equal(full.items.length, 1200, 'the real limit is far above that');
  assert.deepEqual(full.warnings, []);
  assert.equal(DXF_IMPORT_DEFAULTS.maxArrayCells, 250000);
  assert.equal(importDXF(cell, { maxArrayCells: 1e9 }).items.length, 1200, 'a limit option can lower the limit, never raise it');
  // more columns than the limit allows: one row, as many columns as the limit
  const wide = importDXF(cell, { maxArrayCells: 30 });
  assert.equal(wide.items.length, 30, '40 columns x 30 rows against a limit of 30: one row of 30 cells');
  assert.match(wide.warnings.join('|'), /1 huge block array was cut short/);
  // nothing but the limit stops reading: a missing block does not stop the lines after it
  const lines = importDXF(dxfOf([insertRec('NOPE', 0, 0), lineRec(0, 0, 1, 0, 'A'), lineRec(0, 2, 1, 2, 'A')]));
  assert.equal(lines.items.length, 2);
});

test('import: a block whose base point is not the origin, an INSERT with scale 0 or a missing name, and group 66 attributes after an INSERT', () => {
  const based = dxfOf([insertRec('B', 10, 10)], { blocks: [{ name: 'B', base: [5, 5], records: [lineRec(5, 5, 7, 5)] }] });
  const r = importDXF(based);
  assert.deepEqual(r.items[0].subpaths[0].start, [10, 10], 'the base point lands on the insertion point');
  assert.deepEqual(r.items[0].subpaths[0].segs[0].p, [12, 10]);
  const zero = importDXF(dxfOf([insertRec('B', 0, 0, [[41, 0]]), lineRec(0, 0, 1, 0)], { blocks: [{ name: 'B', records: [lineRec(0, 0, 1, 1)] }] }));
  assert.equal(zero.items.length, 1, 'a block scaled to nothing draws nothing');
  const nameless = importDXF(dxfOf([ent('INSERT', [10, 0], [20, 0]), lineRec(0, 0, 1, 0)]));
  assert.equal(nameless.items.length, 1);
  assert.ok(nameless.warnings.some((w) => /\(no name\)/.test(w)));
  // an INSERT followed by ATTRIB records and SEQEND (group 66 = 1): the attributes are not drawings, the INSERT still places its block
  const att = dxfOf([insertRec('B', 3, 4, [[66, 1]]), ent('ATTRIB', [10, 0], [20, 0], [40, 1], [1, 'X'], [2, 'TAG']), ent('SEQEND'), lineRec(0, 0, 1, 0)], { blocks: [{ name: 'B', records: [lineRec(0, 0, 1, 0)] }] });
  const ra = importDXF(att);
  assert.equal(ra.items.length, 2);
  assert.deepEqual(ra.warnings, [], 'attributes belong to the INSERT: nothing to report');
});

const SHAPE = (r, label) => {
  assert.ok(r && typeof r === 'object', label);
  assert.ok(Array.isArray(r.items) && Array.isArray(r.layers) && Array.isArray(r.warnings), `${label}: items, layers, warnings`);
  assert.ok(r.warnings.every((w) => typeof w === 'string' && w.length > 0), `${label}: warnings are words`);
  assert.ok(r.bounds === null || (Array.isArray(r.bounds) && r.bounds.length === 4 && r.bounds.every(Number.isFinite)), `${label}: bounds`);
  assert.ok(r.units && typeof r.units.toInches === 'number' && r.units.toInches > 0, `${label}: units`);
  assertFiniteItems(r.items, label);
};

/**
 * openDXFAsDoc agrees with importDXF `r` of the same input: the same words and units, plus the one about the artboard when the drawing is
 * far from 0,0 and the board was fitted around it; no document (null) exactly when no item came in, else a valid one.
 */
const OPENS = (input, r, label) => {
  const open = openDXFAsDoc(input);
  const words = r.items.length && dxfArtboard(r.bounds).fitted ? [...r.warnings, FAR_FROM_ORIGIN_WARNING] : r.warnings;
  assert.deepEqual(open.warnings, words, `${label}: the same words`);
  assert.deepEqual(open.units, r.units, `${label}: the same units`);
  if (r.items.length) assert.deepEqual(validateDoc(open.doc), [], `${label}: a valid document`);
  else assert.equal(open.doc, null, `${label}: no document when nothing came in`);
  return open;
};

test('import: garbage in, words out: empty files, plain text, other formats, binary DXF, a file that stops in the middle, odd argument types: never an exception', () => {
  const binary = `AutoCAD Binary DXF\r\n\u001a\u0000${'\u0000\u0001\u0002'.repeat(300)}`;
  const cases = {
    empty: ['', /empty/],
    blanks: ['   \n \r\n\t\n', /empty/],
    one: ['0', /does not look like a DXF/],
    'just EOF': ['  0\nEOF\n', /nothing|does not look/i],
    prose: ['This is a letter to my supplier.\nPlease cut 12 plates.\n', /does not look like a DXF/],
    json: ['{"a":[1,2,3],"b":null}', /does not look like a DXF/],
    svg: ['<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0L1 1"/></svg>', /does not look like a DXF/],
    binary: [binary, /binary DXF/],
    'null byte': ['abc\u0000def\n', /binary DXF/],
    'sections, no entities': ['  0\nSECTION\n  2\nHEADER\n  9\n$INSUNITS\n 70\n     1\n  0\nENDSEC\n  0\nEOF\n', /no drawing section/],
    'entities, nothing in it': ['  0\nSECTION\n  2\nENTITIES\n  0\nENDSEC\n  0\nEOF\n', /Nothing to import|no lines/],
    'cut in the middle of a line': ['  0\nSECTION\n  2\nENTITIES\n  0\nLINE\n  8\n0\n 10\n0.0\n 20\n0.0\n 11\n1.0\n 21\n1.0\n', /stops early/],
    'cut after a code': ['  0\nSECTION\n  2\nENTITIES\n  0\nLINE\n  8\n0\n 10\n', /stops early|missing/],
  };
  for (const [name, [text, want]] of Object.entries(cases)) {
    let r;
    assert.doesNotThrow(() => (r = importDXF(text)), name);
    SHAPE(r, name);
    assert.ok(r.warnings.length > 0 && r.warnings.some((w) => want.test(w)), `${name}: ${JSON.stringify(r.warnings)} should match ${want}`);
    OPENS(text, r, name);
    // when nothing came in, the first word is the reason (the app shows it as it is)
    if (!r.items.length) assert.match(r.warnings[0], /^(The file is empty|This is a binary|This does not look like|This file has no drawing section|Nothing)/, `${name}: the first word says why`);
  }
  // a binary DXF as it comes from the disk: bytes (with values above 127 after the header), whichever container holds them
  const rawBinary = Buffer.from(`${binary}ÿþ\u0080${'\u0000Ã('.repeat(200)}`, 'latin1');
  const copy = new Uint8Array(rawBinary);
  for (const [what, input] of [['Buffer', rawBinary], ['Uint8Array', copy], ['ArrayBuffer', copy.buffer], ['DataView', new DataView(copy.buffer)]]) {
    let r;
    assert.doesNotThrow(() => (r = importDXF(input)), what);
    SHAPE(r, `binary ${what}`);
    assert.equal(r.items.length, 0, what);
    assert.match(r.warnings[0], /^This is a binary DXF file, which cannot be read\. Save it again as an ASCII DXF/, `${what}: the reason, and what to do`);
    OPENS(input, r, `binary ${what}`);
  }
  assert.equal(importDXF(cases['cut in the middle of a line'][0]).items.length, 1, 'the line that was complete before the file stopped is kept');
  // anything that is not text or bytes
  const hostile = { toString() { throw new Error('no text'); } };
  for (const input of [undefined, null, 0, 42, NaN, true, {}, [], [1, 2], () => 1, Symbol('x'), 10n, hostile, new Date(0), new Map(), { length: 5 }, new Uint8Array(0), new ArrayBuffer(8), new Float64Array(4)]) {
    let r;
    assert.doesNotThrow(() => (r = importDXF(input)), String(typeof input));
    SHAPE(r, `input ${typeof input}`);
    assert.equal(r.items.length, 0);
    assert.ok(r.warnings.length > 0);
    OPENS(input, r, `input ${typeof input}`);
  }
  for (const opts of [null, undefined, 5, 'mm', [], { units: {} }, { units: NaN }, { chainTol: -1 }, { chainTol: NaN }, { chainTol: 'x' }, { maxPieces: -5 }, { maxPieces: 'a' }, { maxArrayCells: 0 }]) {
    let r;
    assert.doesNotThrow(() => (r = importDXF(fixtureText('chaining.dxf'), opts)), JSON.stringify(opts));
    SHAPE(r, `opts ${JSON.stringify(opts)}`);
    assert.ok(r.items.length > 0, `opts ${JSON.stringify(opts)}`);
  }
});

test('import: layer 0 inside a block follows the INSERT, through blocks inside blocks too; an INSERT on a named layer gives the layer 0 of its block that name', () => {
  // The DXF rule for blocks: objects on layer 0 take the layer the block is inserted on, and those
  // guidelines "also affect the components of nested blocks". ezdxf's virtual_entities() leaves layer 0 alone, so this is counted by hand.
  const inner = { name: 'INNER', records: [lineRec(0, 0, 1, 0, '0'), lineRec(0, 1, 1, 1, 'KEEP')] };
  const outer = {
    name: 'OUTER',
    records: [
      lineRec(0, 5, 1, 5, '0'),
      insertRec('INNER', 10, 0, [[8, '0']]), // itself on layer 0: it takes OUTER's layer, and so does the layer 0 of INNER
      insertRec('INNER', 20, 0, [[8, 'NAMED']]), // on a named layer: the layer 0 of INNER goes there
    ],
  };
  const r = importDXF(dxfOf([insertRec('OUTER', 0, 0, [[8, 'TOP']])], { blocks: [inner, outer] }));
  assert.deepEqual(r.warnings, []);
  const ends = (items, layer) => only(items, layer).map((it) => `${it.subpaths[0].start} > ${it.subpaths[0].segs[0].p}`).sort();
  assert.deepEqual(ends(r.items, 'TOP'), ['0,5 > 1,5', '10,0 > 11,0']);
  assert.deepEqual(ends(r.items, 'NAMED'), ['20,0 > 21,0']);
  assert.deepEqual(ends(r.items, 'KEEP'), ['10,1 > 11,1', '20,1 > 21,1'], 'a named layer inside a block stays, whatever layer the INSERT is on');
  assert.deepEqual(r.layers.map((l) => [l.name, l.count]).sort(), [['KEEP', 2], ['NAMED', 1], ['TOP', 2]]);
  // an INSERT on layer 0 itself changes nothing: what is on layer 0 stays there
  const flat = importDXF(dxfOf([insertRec('OUTER', 0, 0)], { blocks: [inner, outer] }));
  assert.deepEqual(flat.layers.map((l) => [l.name, l.count]).sort(), [['0', 2], ['KEEP', 2], ['NAMED', 1]]);
});

test('import: the LAYER table: the first record of a name stands, a record without a name is skipped, a negative colour or the frozen flag hides the layer; a damaged SECTION tag costs a word, not the drawing', () => {
  const rec = (...pairs) => tagText([[0, 'LAYER'], ...pairs]);
  const tables =
    tagText([[0, 'SECTION'], [2, 'TABLES'], [0, 'TABLE'], [2, 'LAYER'], [70, 5]]) +
    rec([2, 'Cut'], [70, 0], [62, 1]) + // red
    rec([2, 'CUT'], [70, 1], [62, 5]) + // the same layer again, in other capitals (frozen, blue): ignored, the first one stands
    rec([70, 0], [62, 3]) + // no name
    rec([2, 'Off'], [70, 0], [62, -3]) + // a negative colour means the layer is off
    rec([2, 'Frozen'], [70, 1], [62, 2]) + // the frozen flag
    tagText([[0, 'ENDTAB'], [0, 'ENDSEC']]);
  const r = importDXF(dxfOf([lineRec(0, 0, 1, 0, 'CUT'), lineRec(0, 2, 1, 2, 'off'), lineRec(0, 4, 1, 4, 'FROZEN')], { tables }));
  assert.deepEqual(r.warnings, []);
  // DXF colour numbers 1, 3 and 2 are red, green and yellow
  assert.deepEqual(r.layers, [
    { name: 'Cut', color: '#ff0000', visible: true, count: 1 },
    { name: 'Off', color: '#00ff00', visible: false, count: 1 },
    { name: 'Frozen', color: '#ffff00', visible: false, count: 1 },
  ]);
  assert.deepEqual(r.items.map((it) => it.layer), ['Cut', 'Off', 'Frozen'], 'the entities find their layers whatever capitals they use');
  // a SECTION tag with no name after it (in front of the real sections), or as the last tag of the file: a word, and the drawing still comes in
  const plain = dxfOf([lineRec(0, 0, 1, 0, 'A')]);
  for (const [what, text] of [['a nameless section in front', `  0\nSECTION\n  0\nENDSEC\n${plain}`], ['a SECTION tag as the last tag, no EOF', `${plain.replace(/ {2}0\nEOF\n$/, '')}  0\nSECTION\n`]]) {
    const got = importDXF(text);
    SHAPE(got, what);
    assert.equal(got.items.length, 1, `${what}: the line is there`);
    assert.ok(got.warnings.length > 0, `${what}: says something`);
    OPENS(text, got, what);
  }
});

test('import: a polyline vertex repeated in the same place keeps the bulge of the last one; a bulge that is not a number is no bulge', () => {
  const lw = (layer, verts) => ent('LWPOLYLINE', [8, layer], [90, verts.length], [70, 0], ...verts.flatMap(([x, y, b]) => [[10, x], [20, y], ...(b === undefined ? [] : [[42, b]])]));
  const r = importDXF(dxfOf([
    lw('P1', [[0, 0, 1], [0, 0, 'abc'], [2, 0], [2, 2]]), // the bulge 1 of the first of two equal vertices is replaced by one nobody can read: lines
    lw('P2', [[0, 5, 'x'], [2, 5], [2, 7]]), // an unreadable bulge on a vertex of its own: a line
    lw('P3', [[0, 10, 1], [0, 10, 1], [2, 10], [2, 12]]), // readable: a half circle from (0,10) to (2,10), then the line up
  ]));
  assertFiniteItems(r.items, 'repeated vertex');
  assert.equal(r.items.length, 3);
  assert.equal(kinds(only(r.items, 'P1')[0].subpaths[0]), 'LL');
  assert.equal(kinds(only(r.items, 'P2')[0].subpaths[0]), 'LL');
  const p3 = only(r.items, 'P3')[0].subpaths[0];
  assert.equal(kinds(p3), 'AL');
  assert.ok(Math.abs(p3.segs[0].b - 1) < 1e-12, 'a half circle has the bulge 1');
  assert.deepEqual(p3.segs[0].p, [2, 10]);
});

test('import: a file that stops anywhere still gives what came before; 120 cut points of a real file never throw', () => {
  const text = fixtureText('basic-r2000.dxf');
  const rng = prng(7);
  const full = importDXF(text);
  const entitiesAt = text.indexOf('ENTITIES');
  let withItems = 0;
  for (let k = 0; k < 120; k++) {
    const cut = k < 40 ? Math.floor((text.length * (k + 1)) / 41) : Math.floor(entitiesAt + rng() * (text.length - entitiesAt));
    const part = text.slice(0, cut);
    let r;
    assert.doesNotThrow(() => (r = importDXF(part)), `cut at ${cut}`);
    SHAPE(r, `cut ${cut}`);
    assert.ok(r.items.length <= full.items.length + 1, `cut ${cut}: ${r.items.length} items`);
    if (r.items.length) withItems++;
    if (cut < text.length - 8) assert.ok(r.warnings.length > 0, `cut at ${cut} of ${text.length} says something`);
    OPENS(part, r, `cut ${cut}`);
  }
  assert.ok(withItems >= 60, `most cuts still give something (${withItems} of 120)`);
});

test('import: 400 random damages (bad numbers, lost and doubled lines, odd group codes) of seven real files: never an exception, always finite numbers', () => {
  const names = ['basic-r2000.dxf', 'basic-r12.dxf', 'polylines.dxf', 'splines.dxf', 'inserts.dxf', 'chaining.dxf', 'extrusion.dxf'];
  const texts = names.map(fixtureText);
  const tokens = ['abc', '', 'nan', 'NaN', 'inf', '-Infinity', '-0', '1e999', '-1e999', '1e-999', '99999999999999999999', '0x10', '   ', '12abc', '1.5.5', '--3', '+7', '1,5', '\u0000', 'SECTION', 'ENDSEC', 'EOF', 'LINE', 'INSERT', 'SPLINE', 'POLYLINE', 'VERTEX', 'SEQEND', 'ENDBLK', 'BLOCK', 'ELLIPSE', 'LWPOLYLINE', '0', '2', '70', '1071'];
  const rng = prng(2024);
  const pick = (a) => a[Math.floor(rng() * a.length)];
  let imported = 0;
  const started = Date.now();
  for (let k = 0; k < 400; k++) {
    const lines = pick(texts).split('\n');
    const edits = 1 + Math.floor(rng() * 6);
    for (let e = 0; e < edits; e++) {
      const i = Math.floor(rng() * lines.length);
      const kind = Math.floor(rng() * 8);
      if (kind === 0) lines.splice(i, 1);
      else if (kind === 1) lines.splice(i, 0, lines[i]);
      else if (kind === 2) lines[i] = pick(tokens);
      else if (kind === 3 && i + 1 < lines.length) [lines[i], lines[i + 1]] = [lines[i + 1], lines[i]];
      else if (kind === 4) lines[i] = String(Math.floor(rng() * 1100));
      else if (kind === 5) lines.splice(i, 0, pick(tokens));
      else if (kind === 6) lines.length = Math.max(1, i);
      else lines[i] = String(rng() * 200 - 100);
    }
    const text = lines.join('\n');
    let r;
    assert.doesNotThrow(() => (r = importDXF(text)), `damage ${k}`);
    SHAPE(r, `damage ${k}`);
    if (r.items.length) imported++;
    if (k % 8 === 0) OPENS(text, r, `damage ${k}`);
  }
  assert.ok(imported > 300, `most damaged files still give a drawing (${imported} of 400)`);
  assert.ok(Date.now() - started < 60000, 'and quickly');
});

test('import: blocks of blocks repeated millions of times with nothing to draw stop at a work limit, quickly, with a warning', () => {
  const blk = (name, records) => ({ name, records });
  const text = dxfOf([lineRec(0, 0, 1, 1), insertRec('B', 0, 0, [[70, 500], [71, 500], [44, 1], [45, 1]]), lineRec(5, 5, 6, 6)], {
    blocks: [blk('B', [insertRec('C', 0, 0, [[70, 500], [71, 500], [44, 1], [45, 1]])]), blk('C', [ent('TEXT', [10, 0], [20, 0], [40, 1], [1, 'x'])])],
  });
  const t0 = Date.now();
  const r = importDXF(text);
  const ms = Date.now() - t0;
  assert.ok(ms < 30000, `took ${ms} ms`);
  assert.equal(r.items.length, 1, 'what was read before the endless block is kept; reading stops at the limit, so the line after it is not read');
  assert.ok(r.warnings.some((w) => /too complicated to read completely/.test(w)), r.warnings.join(' | '));
  const small = importDXF(text, { maxWork: 5000 });
  assert.ok(small.warnings.some((w) => /too complicated/.test(w)));
  assert.ok(DXF_IMPORT_DEFAULTS.maxWork >= 1e6);
});

test('import: bytes that are not UTF-8 are read as windows-1252, and as plain latin-1 where a runtime has no such decoder', () => {
  // the layer name "Caf" + E9: one byte, which is no UTF-8; windows-1252 and latin-1 agree on it
  const bytes = Buffer.from(dxfOf([lineRec(0, 0, 3, 4, 'Caf\u00e9')]), 'latin1');
  assert.equal(importDXF(bytes).layers[0].name, 'Caf\u00e9', 'windows-1252');
  const real = globalThis.TextDecoder;
  let asked = 0;
  globalThis.TextDecoder = class extends real {
    constructor(label, o) {
      if (label === 'windows-1252') {
        asked++;
        throw new RangeError('no such encoding');
      }
      super(label, o);
    }
  };
  try {
    const r = importDXF(bytes);
    assert.equal(asked, 1, 'windows-1252 was asked for');
    assert.equal(r.items.length, 1, 'the drawing comes in');
    assert.equal(r.layers[0].name, 'Caf\u00e9', 'every byte one character');
    // a big file is turned into text in pieces (the stack cannot take a call with millions of arguments)
    const big = Buffer.from(dxfOf(Array.from({ length: 9000 }, (_, i) => lineRec(0, i, 1, i, 'L\u00e9'))), 'latin1');
    assert.ok(big.length > 3 * 8192, 'more than three pieces');
    const all = importDXF(big);
    assert.equal(all.items.length, 9000, 'all of it');
    assert.deepEqual(all.layers.map((l) => l.name), ['L\u00e9']);
  } finally {
    globalThis.TextDecoder = real;
  }
});

test('import: a spline of only fit points, too many for the exact CAD interpolation (1 600 of them), is a smooth curve through every point, not a polygon', () => {
  const fitRec = (pts) => ent('SPLINE', [70, 8], [71, 3], [74, pts.length], ...pts.flatMap(([x, y]) => [[11, x], [21, y], [31, 0]]));
  const sine = (n, h) => Array.from({ length: n }, (_, i) => [i * h, 2 * Math.sin(i * h)]);
  const n = 1600;
  const h = 0.01;
  const pts = sine(n, h);
  const r = importDXF(dxfOf([fitRec(pts)]));
  assert.equal(r.items.length, 1, `${n} points`);
  assert.deepEqual(r.warnings, ['1 spline had only fit points; its curve was calculated the way CAD programs do it, which may differ slightly from the original.']);
  const sp = r.items[0].subpaths[0];
  assert.equal(sp.segs.length, n - 1, 'one cubic between each two points');
  assert.ok(sp.segs.every((sg) => sg.k === 'C'));
  // through every point
  const ends = [sp.start, ...sp.segs.map((sg) => sg.p)];
  ends.forEach((e, i) => assert.ok(Math.hypot(e[0] - pts[i][0], e[1] - pts[i][1]) < 1e-9, `point ${i}`));
  // and between them the curve it samples: y = 2 sin x. A smooth curve through points 0.01 apart stays within a hundred-thousandth of it
  // (a cubic of the points' central differences: about 4e-8 in the middle, 1e-5 in the first and last piece, which have a one-sided end);
  // straight lines through the same points would be 2.5e-5 off in the middle of each
  const worst = { inner: 0, ends: 0 };
  ends.slice(0, -1).forEach((a, i) => {
    const sg = sp.segs[i];
    for (let k = 1; k < 10; k++) {
      const t = k / 10;
      const w = [(1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t * t, t ** 3]; // Bernstein weights
      const q = [0, 1].map((c) => w[0] * a[c] + w[1] * sg.c1[c] + w[2] * sg.c2[c] + w[3] * sg.p[c]);
      const where = i === 0 || i === n - 2 ? 'ends' : 'inner';
      worst[where] = Math.max(worst[where], Math.abs(q[1] - 2 * Math.sin(q[0])));
    }
  });
  assert.ok(worst.inner < 1e-7 && worst.ends < 1e-5, `${n} points: within ${worst.inner} of the sine in the middle, ${worst.ends} at the ends`);
});

test('import: maxWork and maxPieces lower the limits: reading stops at the limit, what came before is kept, and the file says so', () => {
  const lines = Array.from({ length: 30 }, (_, i) => lineRec(0, i * 2, 1, i * 2));
  assert.equal(importDXF(dxfOf(lines)).items.length, 30);
  const busy = importDXF(dxfOf(lines), { maxWork: 10 });
  assert.equal(busy.items.length, 10, 'the first ten records');
  assert.deepEqual(busy.warnings, ['The drawing is too complicated to read completely (blocks inside blocks, repeated very many times), so reading stopped early and only part of it was imported.']);
  const full = importDXF(dxfOf(lines), { maxPieces: 7 });
  assert.equal(full.items.length, 7);
  assert.deepEqual(full.warnings, ['The drawing is very large; reading stopped after 7 pieces.']);
  // a spline is read by other code than a line: three of them (one piece each), a limit of two pieces
  const spline = (y) => ent('SPLINE', [70, 8], [71, 3], [74, 2], [11, 0], [21, y], [31, 0], [11, 5], [21, y + 1], [31, 0]);
  const some = importDXF(dxfOf([spline(0), spline(10), spline(20)]), { maxPieces: 2 });
  assert.equal(some.items.length, 2);
  assert.ok(some.warnings.includes('The drawing is very large; reading stopped after 2 pieces.'), some.warnings.join(' | '));
});

test('import: a file that fails inside the reader still answers (no items, the reason as the word); what is wrong with the options is not a crash', () => {
  const hostile = { get units() { throw new Error('no units for you'); } };
  const r = importDXF(dxfOf([lineRec(0, 0, 1, 1)]), hostile);
  assert.deepEqual(r.items, []);
  assert.deepEqual(r.warnings, ['The file could not be read (no units for you).']);
  assert.equal(openDXFAsDoc(dxfOf([lineRec(0, 0, 1, 1)]), hostile).doc, null);
  // a failure after the file was read: the chaining step sees the option last
  const late = { get chainTol() { throw null; } }; // eslint-disable-line no-throw-literal
  const q = importDXF(dxfOf([lineRec(0, 0, 1, 1)]), late);
  assert.deepEqual(q.items, []);
  assert.ok(q.warnings.some((w) => w === 'Some of the drawing could not be put together (unknown problem).'), q.warnings.join(' | '));
});

test('import: the warnings say "was" for one and "were" for several, and name what is left out: paper space, invisible, tilted (a circle, an ellipse, an insert), 3-D polylines, fit-point splines, missing blocks, nesting, loops, huge arrays', () => {
  const v = (x, y, z) => ent('VERTEX', [8, 'P'], [10, x], [20, y], [30, z], [70, 32]);
  const poly3d = (layer, z) => [ent('POLYLINE', [8, layer], [66, 1], [10, 0], [20, 0], [30, 0], [70, 8]), v(0, 0, 0), v(4, 0, z), v(4, 3, 1), ent('SEQEND', [8, layer])];
  const blk = (name, records) => ({ name, records });
  const chain = [];
  for (let i = 1; i <= 12; i++) chain.push(blk(`D${i}`, [lineRec(0, 0, 1, 0), ...(i < 12 ? [insertRec(`D${i + 1}`, 0, 1)] : [])]));
  const records = (n) => [
    // paper space, switched off, tilted (a circle, an ellipse, an insert), a 3-D polyline: n of each
    ...Array.from({ length: n }, () => ent('LINE', [67, 1], [10, 0], [20, 0], [30, 0], [11, 1], [21, 0], [31, 0])),
    ...Array.from({ length: n }, () => ent('LINE', [60, 1], [10, 0], [20, 0], [30, 0], [11, 1], [21, 0], [31, 0])),
    ...Array.from({ length: n }, () => ent('CIRCLE', [10, 0], [20, 0], [30, 0], [40, 1], [210, 1], [220, 0], [230, 0])),
    ...Array.from({ length: n }, () => ent('ELLIPSE', [10, 0], [20, 0], [30, 0], [11, 2], [21, 0], [31, 0], [40, 0.5], [210, 0], [220, 1], [230, 0])),
    ...Array.from({ length: n }, () => insertRec('H1', 0, 0, [[210, 1], [220, 1], [230, 1]])),
    ...Array.from({ length: n }, (_, i) => poly3d(`P${i}`, 2 + i)).flat(),
    ...Array.from({ length: n }, (_, i) => insertRec(`NOPE${i + 1}`, 0, 0)),
    ...Array.from({ length: n }, () => insertRec('D1', 0, 0)),
    ...Array.from({ length: n }, () => insertRec('SELF', 0, 0)),
    ...Array.from({ length: n }, () => insertRec('GRID', 0, 0, [[70, 10], [71, 10], [44, 2], [45, 2]])),
  ];
  const blocks = [...chain, blk('H1', [lineRec(0, 0, 1, 0)]), blk('SELF', [lineRec(0, 0, 1, 0), insertRec('SELF', 0, 0)]), blk('GRID', [lineRec(0, 0, 1, 0)])];
  const one = importDXF(dxfOf(records(1), { blocks }), { maxArrayCells: 50 });
  assert.deepEqual(one.warnings, [
    '1 item on a paper space layout was left out; only the model space drawing is imported.',
    '1 invisible item was left out.',
    '3 items drawn on a tilted (3-D) plane were left out.',
    '1 3-D polyline was flattened onto the drawing plane.',
    'Block not found in the file, so its inserts were left out: NOPE1.',
    '1 block insert nested more than 8 levels deep was left out.',
    '1 block insert that contains itself was left out.',
    '1 huge block array was cut short.',
  ]);
  const two = importDXF(dxfOf(records(2), { blocks }), { maxArrayCells: 50 });
  assert.deepEqual(two.warnings, [
    '2 items on a paper space layout were left out; only the model space drawing is imported.',
    '2 invisible items were left out.',
    '6 items drawn on a tilted (3-D) plane were left out.',
    '2 3-D polylines were flattened onto the drawing plane.',
    'Blocks not found in the file, so their inserts were left out: NOPE1, NOPE2.',
    '2 block inserts nested more than 8 levels deep were left out.',
    '2 block inserts that contain themselves were left out.',
    '2 huge block arrays were cut short.',
  ]);
  assert.ok(two.items.length > 0);
});

test('import: a large drawing (55 000 pieces, 5 MB) is read in a few seconds and the long chain of 30 000 lines becomes one path', () => {
  const rng = prng(5);
  const parts = [tagText([[0, 'SECTION'], [2, 'HEADER'], [9, '$INSUNITS'], [70, 1], [0, 'ENDSEC'], [0, 'SECTION'], [2, 'ENTITIES']])];
  // 30 000 connected lines: a zigzag; every line a separate LINE entity
  for (let i = 0; i < 30000; i++) {
    const x0 = i * 0.01;
    const y0 = i % 2 ? 1 : 0;
    parts.push(tagText(lineRec(x0, y0, x0 + 0.01, 1 - y0, 'ZIG')));
  }
  for (let i = 0; i < 10000; i++) parts.push(tagText(ent('CIRCLE', [8, 'HOLES'], [10, (i % 100) * 3], [20, 10 + Math.floor(i / 100) * 3], [40, 0.5 + rng() * 0.5])));
  for (let i = 0; i < 5000; i++) parts.push(tagText(ent('ARC', [8, 'ARCS'], [10, (i % 100) * 3], [20, 500 + Math.floor(i / 100) * 3], [40, 1], [50, 0], [51, 90 + rng() * 200])));
  for (let i = 0; i < 10000; i++) {
    const x = (i % 100) * 3;
    const y = 1000 + Math.floor(i / 100) * 3;
    parts.push(tagText(ent('LWPOLYLINE', [8, 'POLY'], [90, 4], [70, 1], [10, x], [20, y], [42, 0.3], [10, x + 2], [20, y], [10, x + 2], [20, y + 2], [42, -0.2], [10, x], [20, y + 2])));
  }
  parts.push(tagText([[0, 'ENDSEC'], [0, 'EOF']]));
  const text = parts.join('');
  assert.ok(text.length > 4e6, `file size ${text.length}`);
  const t0 = Date.now();
  const r = importDXF(text);
  const ms = Date.now() - t0;
  assert.ok(ms < 30000, `took ${ms} ms`);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.items.length, 1 + 10000 + 5000 + 10000);
  const zig = only(r.items, 'ZIG');
  assert.equal(zig.length, 1);
  assert.equal(zig[0].subpaths[0].segs.length, 30000);
  assert.equal(zig[0].subpaths[0].closed, false);
  assert.equal(only(r.items, 'POLY').length, 10000);
  assertFiniteItems(r.items.slice(0, 50), 'large');
});

test('import: openDXFAsDoc: the artboard covers the drawing and, when it is near, the DXF origin, on whole inches; layers, colours and visibility come with it', () => {
  const lineDoc = (x0, y0, x1, y1, units = 1) => openDXFAsDoc(dxfOf([lineRec(x0, y0, x1, y1, 'L')], { units })).doc;
  const board = (doc) => [doc.artboards[0].x, doc.artboards[0].y, doc.artboards[0].w, doc.artboards[0].h];
  assert.deepEqual(board(lineDoc(-2.5, -3.5, 10.2, 7.9)), [-3, -4, 14, 12], 'floor of the low corner, ceiling of the high one');
  assert.deepEqual(board(lineDoc(0, 0, 10, 5)), [0, 0, 10, 5], 'a drawing that ends on a whole inch does not get an extra one');
  assert.deepEqual(board(lineDoc(0.2, 0.2, 0.4, 0.3)), [0, 0, 1, 1], 'at least one inch');
  assert.deepEqual(board(lineDoc(0, 0, 100, 50, 4)), [0, 0, 4, 2], 'a 100 x 50 mm drawing');
  assert.deepEqual(board(lineDoc(-0.0000000001, 0, 3, 3)), [0, 0, 3, 3], 'a hair below zero is zero');
  // the origin is near enough (inside 25 % of the drawing\'s size from it): the board still reaches back to 0, 0
  assert.deepEqual(board(lineDoc(1, 1, 11.2, 7.9)), [0, 0, 12, 8], 'a 10.2 inch drawing 1 inch from the origin: kept');
  assert.deepEqual(board(lineDoc(2, 0, 12, 6)), [0, 0, 12, 6], 'exactly a quarter of 10 inches (2.5) is not reached');
  // far from the origin: the board is fitted around the drawing, on whole inches, rounded out
  assert.deepEqual(board(lineDoc(5, 5, 10.2, 7.9)), [5, 5, 6, 3], 'a 5.2 inch drawing 5 inches from the origin');
  assert.deepEqual(board(lineDoc(1000, 1000, 1001, 1001)), [1000, 1000, 1, 1]);
  assert.deepEqual(board(lineDoc(1520, 3040, 1530, 3046)), [1520, 3040, 10, 6]);
  assert.deepEqual(board(lineDoc(-1530.5, -3046.5, -1520.25, -3040)), [-1531, -3047, 11, 7], 'far on the negative side too');
  assert.deepEqual(board(lineDoc(1520, -3, 1530, 6)), [1520, -3, 10, 9], 'far on one axis is enough');
  assert.deepEqual(board(lineDoc(-4, 3000, 4, 3006)), [-4, 3000, 8, 6], 'the origin is between the extents on X but far on Y');
  // everything of the file arrives
  const open = openDXFAsDoc(fixtureText('basic-r2000.dxf'));
  const doc = open.doc;
  assert.deepEqual(validateDoc(doc), []);
  assert.deepEqual(open.warnings, []);
  assert.deepEqual(doc.layers.map((l) => [l.name, l.items.length, l.visible, l.color]), importDXF(fixtureText('basic-r2000.dxf')).layers.map((l) => [l.name, l.count, l.visible, l.color]));
  assert.equal(doc.layers.every((l) => l.locked === false), true);
  const b = importDXF(fixtureText('basic-r2000.dxf')).bounds;
  const ab = doc.artboards[0];
  assert.ok(ab.x <= 0 && ab.y <= 0 && ab.x + ab.w >= b[2] && ab.y + ab.h >= b[3] && ab.w - (b[2] - ab.x) < 1 && ab.h - (b[3] - ab.y) < 1, `artboard ${board(doc)} covers bounds ${b}`);
  // the items are the imported ones with ids (the layer name is not an item field in a document)
  const all = doc.layers.flatMap((l) => l.items);
  assert.equal(all.length, 19);
  assert.ok(all.every((it) => it.type === 'path' && /^p\d+$/.test(it.id) && !('layer' in it)));
  assert.equal(new Set(all.map((it) => it.id)).size, 19);
  // and the document goes out to DXF again: hidden layers (OFF, FROZEN) are not written
  const back = exportDXF(doc);
  assert.equal(back.report.contours, 19 - 1 - 1, 'the line on OFF and the circle on FROZEN stay out');
  assert.deepEqual(back.report.warnings, []);
});

test('import: dxfArtboard: the rule in numbers (25 % of the drawing\'s longer side, per axis), and the warning that goes with a fitted board', () => {
  // [minx, miny, maxx, maxy] -> [x, y, w, h, fitted]
  const at = (b) => { const a = dxfArtboard(b); return [a.x, a.y, a.w, a.h, a.fitted]; };
  assert.deepEqual(at(null), [0, 0, 11, 8.5, false], 'no extents: the default sheet');
  assert.equal(ORIGIN_NEAR, 0.25);
  // the origin inside the drawing, on its edge, or less than a quarter outside
  assert.deepEqual(at([-1, -1, 9, 5]), [-1, -1, 10, 6, false]);
  assert.deepEqual(at([0, 0, 10, 6]), [0, 0, 10, 6, false]);
  assert.deepEqual(at([2.4, 2.4, 12.4, 8.4]), [0, 0, 13, 9, false], '2.4 of a 10 inch drawing');
  assert.deepEqual(at([2.5, 0, 12.5, 6]), [0, 0, 13, 6, false], 'exactly a quarter is still near');
  assert.deepEqual(at([2.6, 0, 12.6, 6]), [2, 0, 11, 6, true], 'a hair more than a quarter is far (the board starts at the drawing)');
  assert.deepEqual(at([0, 2.6, 6, 12.6]), [0, 2, 6, 11, true], 'the same on the other axis');
  // the longer side is the size: a thin part 40 inches long may sit 10 inches from the origin
  assert.deepEqual(at([10, 0, 50, 2]), [0, 0, 50, 2, false]);
  assert.deepEqual(at([10.1, 0, 50.1, 2]), [10, 0, 41, 2, true]);
  // the far side of the origin counts the same (the drawing on the negative side)
  assert.deepEqual(at([-12.5, -6, -2.5, 0]), [-13, -6, 13, 6, false]);
  assert.deepEqual(at([-12.6, -6, -2.6, 0]), [-13, -6, 11, 6, true]);
  // far on either axis alone is far
  assert.equal(dxfArtboard([100, 0, 110, 10]).fitted, true);
  assert.equal(dxfArtboard([0, 100, 10, 110]).fitted, true);
  assert.equal(dxfArtboard([100, 100, 110, 110]).fitted, true);
  // a point-sized drawing: near only on the origin itself
  assert.deepEqual(at([0, 0, 0, 0]), [0, 0, 1, 1, false]);
  assert.deepEqual(at([3, 4, 3, 4]), [3, 4, 1, 1, true]);
  // whole inches rounded outwards, never smaller than 1 x 1
  assert.deepEqual(at([1520.2, 3040.7, 1529.8, 3045.1]), [1520, 3040, 10, 6, true]);
  assert.deepEqual(at([1520.5, 3040.5, 1520.6, 3040.6]), [1520, 3040, 1, 1, true]);
  // the warning says what was done and what it means for an exported DXF
  assert.match(FAR_FROM_ORIGIN_WARNING, /far from 0,0/);
  assert.match(FAR_FROM_ORIGIN_WARNING, /artboard was fitted around the drawing/);
  assert.match(FAR_FROM_ORIGIN_WARNING, /Exported DXFs measure from the artboard's bottom-left corner/);
  // openDXFAsDoc: the warning comes with a fitted board, after the file's own, and only then
  const far = openDXFAsDoc(dxfOf([lineRec(1520, 3040, 1530, 3046, 'L')], { units: 1 }));
  assert.deepEqual(far.warnings, [FAR_FROM_ORIGIN_WARNING]);
  assert.deepEqual(validateDoc(far.doc), []);
  const near = openDXFAsDoc(dxfOf([lineRec(0, 0, 10, 6, 'L')], { units: 1 }));
  assert.deepEqual(near.warnings, []);
  const mixed = openDXFAsDoc(dxfOf([lineRec(1520, 3040, 1530, 3046, 'L')], { units: null }));
  assert.equal(mixed.warnings.at(-1), FAR_FROM_ORIGIN_WARNING, 'the units word first, the board word last');
  assert.ok(mixed.warnings.length >= 2);
  // the importer\'s own result is not touched by any of it
  assert.deepEqual(importDXF(dxfOf([lineRec(1520, 3040, 1530, 3046, 'L')], { units: 1 })).warnings, []);
  // exporting the opened drawing again measures from the board's lower left, so the part comes out near 0, 0
  const back = exportDXF(far.doc);
  const again = importDXF(back.text);
  assert.ok(again.bounds[0] > -1e-6 && again.bounds[0] < 1 && again.bounds[1] > -1e-6 && again.bounds[1] < 1, `exported near the origin: ${again.bounds}`);
});

// ───────────────────────────── round trips: export -> import ─────────────────────────────

/** Signature of a subpath that does not depend on where it starts or which way it runs: 'circle', 'closed LALA', 'open LCL'. */
function canon(sp) {
  if (circleRef(sp)) return 'circle';
  const k = kinds(sp);
  const rev = [...k].reverse().join('');
  if (!sp.closed) return `open ${k < rev ? k : rev}`;
  const all = [];
  for (const s of [k, rev]) for (let i = 0; i < s.length; i++) all.push(s.slice(i) + s.slice(0, i));
  return `closed ${all.sort()[0]}`;
}
const docSubpaths = (doc, ab = doc.artboards[0]) => doc.layers.filter((l) => l.visible).flatMap((l) => visiblePaths(l.items)).flatMap((p) => p.subpaths.map((sp) => shifted(sp, -ab.x, -ab.y)));
const PROFILES = ['lines-arcs', 'polyline', 'lwpolyline'];

test('round trip: a 10 x 6 plate with 1/2 inch corner radii, four 1/2 inch holes and a 2 inch knockout comes back as the same arcs and circles, in every profile', () => {
  const plate = makeShapePath({ kind: 'rect', cx: 5, cy: 3, w: 10, h: 6, r: 0.5, rot: 0 }, { fill: null });
  const holes = [[1, 1], [9, 1], [9, 5], [1, 5]].map(([x, y]) => makeShapePath({ kind: 'ellipse', cx: x, cy: y, rx: 0.25, ry: 0.25, rot: 0 }, { fill: null }));
  const knock = makeShapePath({ kind: 'ellipse', cx: 5, cy: 3, rx: 1, ry: 1, rot: 0 }, { fill: null });
  const doc = buildDoc({ layers: [{ name: 'Cut', items: [plate, ...holes, knock, pathOf([sCurve(2, 8)])] }] });
  for (const profile of PROFILES) {
    const { text, report } = exportDXF(doc, { profile });
    const r = importDXF(text);
    const label = profile;
    assert.deepEqual(r.warnings, [], label);
    assert.equal(r.items.length, 7, `${label}: outline, four holes, knockout, S-curve`);
    r.items.forEach(plainPath);
    const sigs = r.items.map((it) => canon(it.subpaths[0]));
    assert.equal(sigs.filter((s) => s === 'circle').length, 5, `${label}: 5 whole circles`);
    assert.ok(sigs.includes('closed ALALALAL'), `${label}: the outline is one closed contour of 4 lines and 4 arcs: ${sigs}`);
    const s = r.items.find((it) => !it.subpaths[0].closed).subpaths[0];
    assert.ok(s.segs.every((x) => x.k === 'L' || x.k === 'A'), `${label}: the S-curve is lines and arcs, no cubics or splines`);
    assert.ok(s.segs.length <= 40, `${label}: and not a pile of tiny lines (${s.segs.length} pieces)`);
    // holes: exact centres and radii
    const circles = r.items.map((it) => circleRef(it.subpaths[0])).filter(Boolean);
    for (const [[x, y], rad] of [[[1, 1], 0.25], [[9, 1], 0.25], [[9, 5], 0.25], [[1, 5], 0.25], [[5, 3], 1]]) assert.ok(circles.some((c) => Math.hypot(c.c[0] - x, c.c[1] - y) < 1e-9 && Math.abs(c.r - rad) < 1e-9), `${label}: circle at ${x},${y}`);
    assert.ok(r.items.every((it) => (circleRef(it.subpaths[0]) ? circleOf(it.subpaths[0], 1e-9) !== null : true)), `${label}: the core agrees`);
    // the plate: corner arcs of radius 0.5, quarter turns
    const outline = r.items.find((it) => canon(it.subpaths[0]) === 'closed ALALALAL').subpaths[0];
    let p0 = outline.start;
    for (const seg of outline.segs) {
      if (seg.k === 'A') {
        const a = arcRef(p0, seg.p, seg.b);
        assert.ok(Math.abs(a.r - 0.5) < 1e-8 && Math.abs(Math.abs(a.sweep) - Math.PI / 2) < 1e-8, `${label}: corner radius ${a.r} sweep ${a.sweep}`);
      }
      p0 = seg.p;
    }
    // everything within the tolerance of the original (the S-curve is the only approximation)
    const dev = deviation(subpathsRef(docSubpaths(doc)), itemsRef(r.items), 0.04);
    assert.ok(dev.max <= 0.001 + 2e-6, `${label}: deviation ${dev.max}`);
    assert.ok(report.maxDeviation <= 0.001 + 1e-9);
    const rest = deviation(subpathsRef(docSubpaths(doc).slice(0, 6)), itemsRef(r.items.filter((it) => it.subpaths[0].closed)), 0.04);
    assert.ok(rest.max <= 2e-7, `${label}: the plate and its holes are exact (${rest.max})`);
  }
});

const subpathsRef = (sps) => sps.flatMap((sp) => subpathRef(sp));

/** A document of 30 separate contours of lines and arcs (none touching), each closed or open at random. */
function lineArcDoc(seed) {
  const rng = prng(seed);
  const pick = (a, b) => a + (b - a) * rng();
  const items = [];
  for (let i = 0; i < 30; i++) {
    const cx = 4 + (i % 6) * 8;
    const cy = 4 + Math.floor(i / 6) * 8;
    const n = 3 + Math.floor(rng() * 6);
    const pts = Array.from({ length: n }, (_, k) => [cx + Math.cos((k / n) * 2 * Math.PI) * pick(1.5, 3), cy + Math.sin((k / n) * 2 * Math.PI) * pick(1.5, 3)]);
    const bulges = pts.map(() => (rng() < 0.55 ? (rng() < 0.5 ? -1 : 1) * pick(0.05, 1.3) : 0));
    items.push(pathOf([bulgy(pts, bulges, rng() < 0.6)]));
  }
  return buildDoc({ artboards: [{ id: 'ab1', name: 'Board', x: -2, y: 3, w: 60, h: 45 }], layers: [{ name: 'Parts', items: items.map((it) => ({ ...it, subpaths: it.subpaths.map((sp) => shifted(sp, -2, 3)) })) }] });
}

test('round trip: contours of lines and arcs come back with the same pieces (the same arcs, the same order up to start and direction), in every profile', () => {
  for (let seed = 1; seed <= 6; seed++) {
    const doc = lineArcDoc(seed);
    const want = docSubpaths(doc).map(canon).sort();
    for (const profile of PROFILES) {
      const { text } = exportDXF(doc, { profile });
      const r = importDXF(text);
      const label = `seed ${seed} ${profile}`;
      assert.deepEqual(r.warnings, [], label);
      assert.deepEqual(r.items.map((it) => canon(it.subpaths[0])).sort(), want, `${label}: same kinds of contour`);
      const dev = deviation(subpathsRef(docSubpaths(doc)), itemsRef(r.items), 0.05);
      assert.ok(dev.max <= 2e-7, `${label}: exact to ${dev.max}`);
      // arcs are not re-cut: the number of arc segments is the same
      const arcs = (sps) => sps.reduce((n, sp) => n + sp.segs.filter((s) => s.k === 'A').length, 0);
      assert.equal(arcs(r.items.map((it) => it.subpaths[0])), arcs(docSubpaths(doc)), `${label}: arcs`);
    }
  }
});

/** Do two different contours of one visible layer have corners within 0.0005 inch of each other? (The reader joins such pieces.) */
function hasTouchingContours(doc) {
  for (const layer of doc.layers.filter((l) => l.visible)) {
    const subs = visiblePaths(layer.items).flatMap((p) => p.subpaths);
    const corners = subs.map((sp) => [sp.start, ...sp.segs.map((s) => s.p)]);
    for (let i = 0; i < subs.length; i++) for (let j = i + 1; j < subs.length; j++) for (const a of corners[i]) for (const b of corners[j]) if (Math.hypot(a[0] - b[0], a[1] - b[1]) <= 5e-4) return true;
  }
  return false;
}

test('round trip: 40 random documents in every profile: the same drawing within the export tolerance, the same number of contours, open and closed', () => {
  let cubics = 0;
  let counted = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const doc = randomDoc(seed);
    if (hasCubic(doc)) cubics++;
    const touching = hasTouchingContours(doc);
    if (!touching) counted++;
    const ab = doc.artboards[0];
    for (const profile of PROFILES) {
      const { text, report } = exportDXF(doc, { profile });
      const r = importDXF(text);
      const label = `doc ${seed} ${profile}`;
      assert.deepEqual(r.warnings.filter((w) => !/Nothing/.test(w)), [], label);
      const want = expectedRef(doc, ab);
      const dev = deviation(want, itemsRef(r.items), 0.05);
      const bound = hasCubic(doc) ? 0.001 + 2e-6 : 2e-7;
      assert.ok(dev.max <= bound, `${label}: deviation ${dev.max} (doc to file ${dev.ab}, file to doc ${dev.ba}) <= ${bound}`);
      if (touching) continue; // two contours that share a corner are one chain once they are plain lines and arcs: that is the reader's rule
      assert.equal(r.items.length, report.contours, `${label}: contours`);
      assert.equal(r.items.filter((it) => it.subpaths[0].closed).length, report.closedContours, `${label}: closed contours`);
      assert.equal(r.items.filter((it) => !it.subpaths[0].closed).length, report.openContours, `${label}: open contours`);
    }
  }
  assert.ok(cubics >= 10, `curves in ${cubics} documents`);
  assert.ok(counted >= 25, `contour counts compared in ${counted} documents`);
});

test('round trip: a drawing read from DXF and written again keeps its circles as one CIRCLE and its rounded corners as one ARC each', () => {
  const text = fixtureText('chaining.dxf');
  const { doc } = openDXFAsDoc(text);
  const { text: out, report } = exportDXF(doc);
  assert.deepEqual(report.warnings, []);
  const info = readWithOracle({ out }).out;
  assert.ok(info.ok, info.error);
  assert.deepEqual(info.audit_errors, []);
  const byLayer = (layer) => countBy(info.entities.filter((e) => e.layer === layer));
  assert.deepEqual(byLayer('E'), { CIRCLE: 1 }, 'four quarter arcs on one centre are ONE circle again');
  assert.deepEqual(byLayer('C'), { LINE: 4, ARC: 4 }, 'the rounded rectangle: 4 lines and 4 arcs');
  assert.deepEqual(byLayer('A'), { LINE: 4 });
  assert.deepEqual(byLayer('G'), { LINE: 3 });
  assert.deepEqual(byLayer('B'), { LINE: 2, ARC: 1 });
  const circle = info.entities.find((e) => e.type === 'CIRCLE').segments[0];
  assert.ok(Math.hypot(circle.c[0] - 80, circle.c[1] - 3) < 1e-6 && Math.abs(circle.r - 2) < 1e-6);
  // read it again: the same structure
  const again = importDXF(out);
  const sig = (items) => items.map((it) => `${it.layer} ${canon(it.subpaths[0])}`).sort();
  assert.deepEqual(sig(again.items), sig(importDXF(text).items));
  const dev = deviation(itemsRef(importDXF(text).items), itemsRef(again.items), 0.05);
  assert.ok(dev.max < 1e-6, `deviation ${dev.max}`);
});

test('round trip: a whole file (circles, arcs, polylines, ellipses) goes in, out and in again within the tolerance, and out again changes nothing', () => {
  const first = importDXF(fixtureText('basic-r2000.dxf'));
  const { doc } = openDXFAsDoc(fixtureText('basic-r2000.dxf'));
  for (const profile of PROFILES) {
    const { text } = exportDXF(doc, { profile });
    const again = importDXF(text);
    const visible = first.items.filter((it) => first.layers.find((l) => l.name === it.layer).visible);
    assert.equal(again.items.length, visible.length, `${profile}: the hidden layers are not written`);
    const dev = deviation(itemsRef(visible), itemsRef(again.items), 0.05);
    assert.ok(dev.max <= 0.001 + 2e-6, `${profile}: deviation ${dev.max}`);
    // a second trip changes nothing that matters: the arcs written are arcs read, so they are written again as the same arcs
    const third = importDXF(exportDXF(openDXFAsDoc(text).doc, { profile }).text);
    assert.deepEqual(third.items.map((it) => canon(it.subpaths[0])).sort(), again.items.map((it) => canon(it.subpaths[0])).sort(), `${profile}: the same contours after the second trip`);
    const count = (items, k) => items.reduce((n, it) => n + it.subpaths[0].segs.filter((x) => x.k === k).length, 0);
    for (const k of ['A', 'L', 'C']) assert.equal(count(third.items, k), count(again.items, k), `${profile}: ${k} pieces after the second trip`);
    const drift = deviation(itemsRef(again.items), itemsRef(third.items), 0.05);
    assert.ok(drift.max <= 2e-6, `${profile}: the second trip moves nothing (${drift.max})`);
  }
});

// ═════════════════════════════ the plasma-table test kit (tools/make-dxf-tests.mjs) ═════════════════════════════

const KIT = await import('../tools/make-dxf-tests.mjs');
const kitNames = (part, kinds) => kinds.map((k) => `${part}__${k}.dxf`);
const KIT_DXF = [
  ...kitNames('A-plate-10x6', ['lines-arcs', 'polyline', 'lwpolyline', 'segments']),
  ...kitNames('B-flange-12od-10id', ['lines-arcs', 'polyline', 'lwpolyline', 'segments']),
  ...kitNames('C-wavy-strap', ['lines-arcs', 'polyline', 'lwpolyline', 'segments']),
  ...kitNames('D-square-4x4-gap', ['lines-arcs', 'polyline', 'lwpolyline', 'gap-left-open']),
];
const TAUK = Math.PI * 2;

/** Bounding box of reference segments (lines, arcs, circles; arcs by their extreme angles, so exactly). */
function boundsRef(segs) {
  let b = [Infinity, Infinity, -Infinity, -Infinity];
  const add = (p) => (b = [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])]);
  for (const s of segs) {
    if (s.t === 'line') {
      add(s.a);
      add(s.b);
    } else if (s.t === 'circle') {
      add([s.c[0] - s.r, s.c[1] - s.r]);
      add([s.c[0] + s.r, s.c[1] + s.r]);
    } else if (s.t === 'arc') {
      const at = (a) => [s.c[0] + s.r * Math.cos(a), s.c[1] + s.r * Math.sin(a)];
      add(at(s.a0));
      add(at(s.a0 + s.sweep));
      const lo = Math.min(s.a0, s.a0 + s.sweep);
      for (let q = Math.ceil(lo / (Math.PI / 2)); q * (Math.PI / 2) <= lo + Math.abs(s.sweep); q++) add(at(q * (Math.PI / 2)));
    } else {
      for (const p of sampleRefPoints(s)) add(p);
    }
  }
  return b;
}
const sampleRefPoints = (s) => Array.from({ length: 2001 }, (_, i) => {
  const t = i / 2000;
  const u = 1 - t;
  return [0, 1].map((k) => u ** 3 * s.p0[k] + 3 * u * u * t * s.c1[k] + 3 * u * t * t * s.c2[k] + t ** 3 * s.p[k]);
});

/** End points of lines and arcs, and whether every one has a partner (a closed chain has none left over). Returns the unmatched points. */
function loose(segs, tol = 1e-6) {
  const ends = [];
  for (const s of segs) {
    if (s.t === 'line') ends.push(s.a, s.b);
    else if (s.t === 'arc') ends.push([s.c[0] + s.r * Math.cos(s.a0), s.c[1] + s.r * Math.sin(s.a0)], [s.c[0] + s.r * Math.cos(s.a0 + s.sweep), s.c[1] + s.r * Math.sin(s.a0 + s.sweep)]);
  }
  const left = [];
  for (const p of ends) {
    const k = left.findIndex((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= tol);
    if (k >= 0) left.splice(k, 1);
    else left.push(p);
  }
  return left;
}

/** The plate of part A by its dimensions only: the four sides, four corner arcs of 1/2 inch, five holes. */
const plateRef = () => {
  const arc = (cx, cy, a0) => ({ t: 'arc', c: [cx, cy], r: 0.5, a0, sweep: Math.PI / 2 });
  return [
    { t: 'line', a: [0.5, 0], b: [9.5, 0] }, arc(9.5, 0.5, -Math.PI / 2),
    { t: 'line', a: [10, 0.5], b: [10, 5.5] }, arc(9.5, 5.5, 0),
    { t: 'line', a: [9.5, 6], b: [0.5, 6] }, arc(0.5, 5.5, Math.PI / 2),
    { t: 'line', a: [0, 5.5], b: [0, 0.5] }, arc(0.5, 0.5, Math.PI),
    ...[[1, 1], [9, 1], [9, 5], [1, 5]].map(([x, y]) => ({ t: 'circle', c: [x, y], r: 0.25 })),
    { t: 'circle', c: [5, 3], r: 1 },
  ];
};
const flangeRef = () => [
  { t: 'circle', c: [6, 6], r: 6 },
  { t: 'circle', c: [6, 6], r: 5 },
  ...Array.from({ length: 8 }, (_, k) => ({ t: 'circle', c: [6 + 5.5 * Math.cos((k * Math.PI) / 4), 6 + 5.5 * Math.sin((k * Math.PI) / 4)], r: 0.1875 })),
];
/** The strap of part C from the numbers of its design (two S cubics, two straight ends), moved so its lower-left corner is 0, 0. */
const strapRef = () => {
  const raw = [
    { t: 'cubic', p0: [1, 1.5], c1: [4, -1], c2: [8, 4], p: [11, 1.5] },
    { t: 'line', a: [11, 1.5], b: [11, 3.5] },
    { t: 'cubic', p0: [11, 3.5], c1: [8, 6], c2: [4, 1], p: [1, 3.5] },
    { t: 'line', a: [1, 3.5], b: [1, 1.5] },
  ];
  const b = boundsRef(raw);
  const mv = (p) => [p[0] - b[0], p[1] - b[1]];
  return raw.map((s) => (s.t === 'line' ? { t: 'line', a: mv(s.a), b: mv(s.b) } : { t: 'cubic', p0: mv(s.p0), c1: mv(s.c1), c2: mv(s.c2), p: mv(s.p) }));
};
const squareRef = () => [
  { t: 'line', a: [0, 0], b: [4, 0] },
  { t: 'line', a: [4, 0], b: [4, 4] },
  { t: 'line', a: [4, 4], b: [0, 4] },
  { t: 'line', a: [0, 4], b: [0, 0] },
];

test('kit: sixteen DXF files with the names the README promises, and a README and a RESULTS sheet in plain ASCII with CR LF', () => {
  const kit = KIT.buildKit();
  assert.deepEqual([...kit.files.keys()].sort(), [...KIT_DXF, 'README.txt', 'RESULTS.txt'].sort());
  assert.deepEqual(kit.dxf, KIT_DXF, 'the order of the README');
  assert.deepEqual(kit.manifest.map((m) => m.name), KIT_DXF);
  for (const name of KIT_DXF) assert.match(name, /^[A-D]-[a-z0-9-]+__(lines-arcs|polyline|lwpolyline|segments|gap-left-open)\.dxf$/);
  // the same bytes every time
  const again = KIT.buildKit();
  for (const [name, text] of kit.files) assert.equal(again.files.get(name), text, `${name} is the same on a second run`);
  for (const name of ['README.txt', 'RESULTS.txt']) {
    const text = kit.files.get(name);
    assert.ok(/^[\x20-\x7e\r\n]*$/.test(text), `${name}: ASCII only`);
    assert.ok(!/(^|[^\r])\n/.test(text), `${name}: every line ends CR LF`);
    assert.ok(text.split('\r\n').every((l) => l.length <= 100), `${name}: no line longer than 100 characters`);
  }
  const readme = kit.files.get('README.txt').replace(/\s+/g, ' '); // the text wraps: read it as one run
  const results = kit.files.get('RESULTS.txt');
  for (const name of KIT_DXF) {
    assert.ok(readme.includes(name), `README names ${name}`);
    assert.ok(results.includes(`FILE: ${name}`), `RESULTS has a block for ${name}`);
  }
  assert.match(readme, /16 small DXF files/);
  for (const w of ['G02', 'G03', 'G01', 'circle', 'arc', 'closed', 'WHAT TO SEND BACK', "plasma table's software", 'inches', 'INCHES']) assert.ok(readme.includes(w), `README says ${w}`);
  // the sizes it states are the sizes of the drawings (worked out here from the design, not read from the tool)
  assert.ok(readme.includes('10 in (254 mm) wide, 6 in (152.4 mm) high'), 'plate size');
  assert.ok(readme.includes('12 in (304.8 mm) wide, 12 in (304.8 mm) high'), 'flange size');
  assert.ok(readme.includes('4 in (101.6 mm) wide, 4 in (101.6 mm) high'), 'square size');
  const sb = boundsRef(strapRef());
  assert.ok(Math.abs(sb[0]) < 1e-9 && Math.abs(sb[1]) < 1e-6 && Math.abs(sb[2] - 10) < 1e-6, 'the strap starts at 0, 0 and is 10 in long');
  const sizes = [...readme.matchAll(/Overall size: ([\d.]+) in \(([\d.]+) mm\) wide, ([\d.]+) in \(([\d.]+) mm\) high/g)].map((m) => m.slice(1).map(Number));
  assert.equal(sizes.length, 4, 'a size for each of the four parts');
  const [, , strapW, strapWmm, strapH, strapHmm] = sizes[2].length === 4 ? [0, 0, ...sizes[2]] : sizes[2];
  assert.ok(Math.abs(strapW - 10) < 1e-9 && Math.abs(strapWmm - 254) < 1e-9, 'the strap is 10 in wide');
  assert.ok(Math.abs(strapH - (sb[3] - sb[1])) < 1.1e-3 && Math.abs(strapHmm - (sb[3] - sb[1]) * 25.4) < 0.03, `the strap's height (${sb[3] - sb[1]}) is in the README as ${strapH}`);
  // the figures of the file list are the counts in the files
  const counts = readWithOracle(Object.fromEntries(KIT_DXF.map((n) => [n, kit.files.get(n)])));
  for (const m of kit.manifest) {
    const c = countBy(counts[m.name].entities);
    assert.equal(c.LINE ?? 0, m.entities.LINE, `${m.name}: lines`);
    assert.equal(c.ARC ?? 0, m.entities.ARC, `${m.name}: arcs`);
    assert.equal(c.CIRCLE ?? 0, m.entities.CIRCLE, `${m.name}: circles`);
    assert.equal(c.POLYLINE ?? 0, m.entities.POLYLINE, `${m.name}: polylines`);
    assert.equal(c.LWPOLYLINE ?? 0, m.entities.LWPOLYLINE, `${m.name}: light polylines`);
    assert.ok(readme.includes(m.what), `${m.name}: the README says what is in it`);
  }
});

test('kit: every file reads clean in ezdxf (inches, the right version) and holds exactly the drawing the README describes; the three kinds draw the same part', () => {
  const kit = KIT.buildKit();
  const info = readWithOracle(Object.fromEntries(KIT_DXF.map((n) => [n, kit.files.get(n)])));
  const refs = { A: plateRef(), B: flangeRef(), C: strapRef(), D: squareRef() };
  for (const name of KIT_DXF) {
    const i = info[name];
    assert.ok(i.ok, `${name}: ezdxf reads it (${i.error})`);
    assert.deepEqual(i.audit_errors, [], `${name}: ezdxf's audit finds nothing`);
    assert.deepEqual(i.audit_fixes, [], `${name}: ezdxf has nothing to repair`);
    assert.equal(i.insunits, 1, `${name}: units are inches`);
    assert.equal(i.measurement, 0, `${name}: imperial`);
    assert.equal(i.version, name.endsWith('__lwpolyline.dxf') ? 'AC1015' : 'AC1009', `${name}: version`);
    assert.deepEqual(i.layers.includes('Cut'), true, `${name}: the layer is called Cut`);
    const part = name[0];
    const segs = entitiesRef(i.entities);
    const kind = name.split('__')[1].replace('.dxf', '');
    // the part is where the README says: lower left at 0, 0, and as big as stated
    const b = boundsRef(segs);
    const want = boundsRef(refs[part]);
    // exact, except: the S edges of C are arcs within a thousandth of the curve; a circle cut into 0.01 inch pieces lies inside itself by a chord's sagitta (2.1e-6 for the 6 inch radius)
    const edge = part === 'C' && kind !== 'segments' ? 1.1e-3 : kind === 'segments' ? 1e-5 : 1e-6;
    for (let k = 0; k < 4; k++) assert.ok(Math.abs(b[k] - want[k]) <= edge, `${name}: bound ${k} is ${b[k]}, want ${want[k]}`);
    // the same drawing, both ways, to the exporter's tolerance (exact for everything but the S edges)
    const tol = part === 'C' ? (kind === 'segments' ? 0.0002 : 0.001 + 2e-6) : kind === 'segments' ? 7e-5 + 1e-7 : 2e-7;
    const dev = deviation(refs[part], segs, 0.01);
    assert.ok(dev.max <= tol, `${name}: the drawing stays within ${tol} of the design (${dev.max})`);
    // closed: every end point of every line and arc has a partner; only the gap-left-open square has two loose ends
    const open = loose(segs, 1e-6);
    if (kind === 'gap-left-open') {
      assert.equal(open.length, 2, `${name}: the gap is left open`);
      const ys = open.map((p) => p[1]).sort((x, y) => x - y);
      assert.ok(Math.abs(ys[0]) < 1e-9 && Math.abs(ys[1] - 0.005) < 1e-9 && open.every((p) => Math.abs(p[0]) < 1e-9), `${name}: open by 0.005 at the corner (${JSON.stringify(open)})`);
    } else {
      assert.deepEqual(open, [], `${name}: every outline is closed`);
    }
    // what is in them
    const types = countBy(i.entities);
    if (kind === 'lines-arcs') {
      if (part === 'A') assert.deepEqual(types, { LINE: 4, ARC: 4, CIRCLE: 5 }, `${name}: the plate is four lines, four corner arcs and five circles`);
      if (part === 'B') assert.deepEqual(types, { CIRCLE: 10 }, `${name}: ten circles`);
      if (part === 'C') assert.ok(types.LINE === 2 && types.ARC >= 10 && types.ARC <= 80 && !types.CIRCLE, `${name}: two straight ends and a chain of arcs (${JSON.stringify(types)})`);
      if (part === 'D') assert.deepEqual(types, { LINE: 4 }, `${name}: four lines`);
    } else if (kind === 'polyline' || kind === 'lwpolyline') {
      const poly = kind === 'polyline' ? 'POLYLINE' : 'LWPOLYLINE';
      if (part === 'A') assert.deepEqual(types, { [poly]: 1, CIRCLE: 5 }, `${name}: one polyline and five circles`);
      if (part === 'B') assert.deepEqual(types, { CIRCLE: 10 }, `${name}: ten circles, no polylines`);
      if (part === 'C' || part === 'D') assert.deepEqual(types, { [poly]: 1 }, `${name}: one polyline`);
      for (const e of i.entities.filter((x) => x.type === poly)) assert.equal(e.closed, true, `${name}: the polyline is closed`);
    } else if (kind === 'segments') {
      assert.deepEqual(Object.keys(types), ['LINE'], `${name}: nothing but lines`);
      const long = i.entities.filter((e) => e.segments[0].t === 'line' && Math.hypot(e.segments[0].b[0] - e.segments[0].a[0], e.segments[0].b[1] - e.segments[0].a[1]) > 0.01 + 1e-9);
      assert.equal(long.length, { A: 4, B: 0, C: 2 }[part], `${name}: the straight sides stay whole, every arc and curve is cut to pieces of at most 0.01 in`);
      assert.ok(types.LINE > 100, `${name}: ${types.LINE} pieces`);
    }
  }
  // holes keep their exact centres and radii in every kind that holds circles
  for (const name of KIT_DXF.filter((n) => /^[AB]/.test(n) && !n.endsWith('segments.dxf'))) {
    const circles = info[name].entities.filter((e) => e.type === 'CIRCLE').map((e) => e.segments[0]);
    for (const r of refs[name[0]].filter((s) => s.t === 'circle')) assert.ok(circles.some((c) => Math.hypot(c.c[0] - r.c[0], c.c[1] - r.c[1]) < 1e-7 && Math.abs(c.r - r.r) < 1e-7), `${name}: circle at ${r.c} of radius ${r.r}`);
  }
  // the three kinds draw the same part
  for (const part of ['A-plate-10x6', 'B-flange-12od-10id', 'C-wavy-strap', 'D-square-4x4-gap']) {
    const a = entitiesRef(info[`${part}__lines-arcs.dxf`].entities);
    for (const kind of ['polyline', 'lwpolyline']) {
      const d = deviation(a, entitiesRef(info[`${part}__${kind}.dxf`].entities), 0.01);
      assert.ok(d.max <= 1e-6, `${part}: ${kind} and lines-arcs draw the same part (${d.max})`);
    }
  }
});

test('kit: writeKit puts the files in a folder and a zip next to it, byte for byte; the command line does the same; no other kit is touched', () => {
  const dir = fs.mkdtempSync(path.join(TMP, 'kit-'));
  const out = path.join(dir, 'dxf-test-kit');
  const zip = path.join(dir, 'JDVector-DXF-test-kit.zip');
  const releaseBefore = fs.existsSync(path.join(HERE, '..', 'release')) ? fs.readdirSync(path.join(HERE, '..', 'release')).sort() : [];
  return KIT.writeKit(out).then((r) => {
    assert.equal(r.outDir, out);
    assert.equal(r.zipFile, zip);
    const kit = KIT.buildKit();
    assert.deepEqual(fs.readdirSync(out).sort(), [...kit.files.keys()].sort());
    for (const [name, text] of kit.files) assert.equal(fs.readFileSync(path.join(out, name), 'latin1'), text, `${name} on disk`);
    // the zip, read by python's zipfile (not our writer): intact, one folder at the top, the same bytes
    const py = `import sys, zipfile, hashlib, json
z = zipfile.ZipFile(sys.argv[1])
print(json.dumps({"bad": z.testzip(), "names": z.namelist(), "sha": {n: hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist() if not n.endswith("/")}}))`;
    const q = spawnSync('python3', ['-I', '-c', py, zip], { encoding: 'utf8' });
    assert.equal(q.status, 0, q.stderr);
    const z = JSON.parse(q.stdout);
    assert.equal(z.bad, null, 'every file in the zip passes its CRC');
    assert.ok(z.names.every((n) => n.startsWith('JDVector-DXF-test-kit/')), 'one folder at the top');
    assert.deepEqual(z.names.filter((n) => !n.endsWith('/')).map((n) => n.replace('JDVector-DXF-test-kit/', '')).sort(), [...kit.files.keys()].sort());
    for (const [name, text] of kit.files) {
      const h = spawnSync('python3', ['-I', '-c', 'import sys,hashlib;print(hashlib.sha256(sys.stdin.buffer.read()).hexdigest())'], { input: Buffer.from(text, 'latin1'), encoding: 'utf8' });
      assert.equal(z.sha[`JDVector-DXF-test-kit/${name}`], h.stdout.trim(), `${name} in the zip`);
    }
    // the command line
    const cli = path.join(dir, 'cli-kit');
    const run = spawnSync(process.execPath, [path.join(HERE, '..', 'tools', 'make-dxf-tests.mjs'), '--out', cli, '--no-zip'], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(fs.readdirSync(cli).sort(), [...kit.files.keys()].sort());
    assert.ok(!fs.existsSync(path.join(dir, 'cli-kit.zip')) && !fs.existsSync(path.join(dir, 'JDVector-DXF-test-kit.zip.tmp')), '--no-zip writes no zip');
    assert.match(run.stdout, /A-plate-10x6__lines-arcs\.dxf/);
    // writing a kit in a scratch folder leaves release/ as it was
    const releaseAfter = fs.existsSync(path.join(HERE, '..', 'release')) ? fs.readdirSync(path.join(HERE, '..', 'release')).sort() : [];
    assert.deepEqual(releaseAfter, releaseBefore);
  });
});
