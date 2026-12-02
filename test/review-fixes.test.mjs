// Fixes from the outside code review: deep CSS selectors, DXF unit names, File > Place and hidden layers, writeAtomic.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { importSVG } from '../src/core/io/svg-import.js';
import { importDXF } from '../src/core/io/dxf-import.js';
import { visibleOnly } from '../src/app/place.js';

const require = createRequire(import.meta.url);
const bytes = (t) => new TextEncoder().encode(t);

test('svg import: a descendant selector over 45 nested groups finishes fast (no backtracking blow-up)', () => {
  const depth = 45;
  const sel = `z ${'g '.repeat(20)}rect`; // no <z> anywhere: every pairing of the ancestors fails
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><style>${sel}{fill:red}</style>${'<g>'.repeat(depth)}<rect width="5" height="5"/>${'</g>'.repeat(depth)}</svg>`;
  const t0 = Date.now();
  const r = importSVG(bytes(svg));
  assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);
  assert.ok(r.items.length >= 1);
});

test('svg import: descendant and child selectors still match', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><style>g.a > g rect{fill:#ff0000}</style><g class="a"><g><rect width="5" height="5"/></g></g></svg>';
  const r = importSVG(bytes(svg));
  assert.match(JSON.stringify(r.items), /ff0000/i);
});

test('dxf import: a unit name that is an Object.prototype key is not a unit', () => {
  const dxf = '  0\nSECTION\n  2\nENTITIES\n  0\nLINE\n  8\n0\n 10\n0\n 20\n0\n 11\n1\n 21\n0\n  0\nENDSEC\n  0\nEOF\n';
  for (const units of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    const r = importDXF(bytes(dxf), { units });
    assert.ok(r.items.length === 1, units);
    assert.match(JSON.stringify(r.warnings), /not one this reader knows/, `${units} is reported as an unknown unit`);
  }
  assert.doesNotThrow(() => importDXF(bytes(dxf), { units: 'mm' }));
});

test('place: items on layers that are off or frozen are left out, visible ones stay', () => {
  const imported = { items: [{ layer: 'A', n: 1 }, { layer: 'B', n: 2 }, { layer: 'B', n: 3 }], layers: [{ name: 'A', visible: true }, { name: 'B', visible: false }] };
  const { imported: out, left } = visibleOnly(imported);
  assert.equal(left, 2);
  assert.deepEqual(out.items.map((i) => i.n), [1]);
  assert.deepEqual(out.layers.map((l) => l.name), ['A']);
  const same = visibleOnly({ items: [{ layer: 'A' }], layers: [{ name: 'A', visible: true }] });
  assert.equal(same.left, 0);
});

test('place: a real DXF with a frozen layer', () => {
  const t = (c, v) => `${String(c).padStart(3)}\n${v}\n`;
  const dxf = t(0, 'SECTION') + t(2, 'TABLES') + t(0, 'TABLE') + t(2, 'LAYER')
    + t(0, 'LAYER') + t(2, 'CUT') + t(70, 0) + t(62, 7) + t(0, 'LAYER') + t(2, 'HIDE') + t(70, 1) + t(62, 7)
    + t(0, 'ENDTAB') + t(0, 'ENDSEC') + t(0, 'SECTION') + t(2, 'ENTITIES')
    + t(0, 'LINE') + t(8, 'CUT') + t(10, 0) + t(20, 0) + t(11, 5) + t(21, 0)
    + t(0, 'LINE') + t(8, 'HIDE') + t(10, 0) + t(20, 1) + t(11, 5) + t(21, 1)
    + t(0, 'ENDSEC') + t(0, 'EOF');
  const { imported, left } = visibleOnly(importDXF(bytes(dxf)));
  assert.equal(left, 1);
  assert.equal(imported.items.length, 1);
});

test('writeAtomic: writes, replaces, and leaves no temp file; a failed write or rename leaves none and keeps the target', async () => {
  const { writeAtomic } = require('../electron/main.cjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-'));
  try {
    const f = path.join(dir, 'a.txt');
    await writeAtomic(f, 'one');
    await writeAtomic(f, 'two');
    assert.equal(fs.readFileSync(f, 'utf8'), 'two');
    assert.deepEqual(fs.readdirSync(dir), ['a.txt']);
    // the target is a directory: rename fails with EISDIR/ENOTEMPTY-like errors (not in the Windows fallback list): the error goes up, no temp stays
    const d = path.join(dir, 'sub');
    fs.mkdirSync(d);
    fs.writeFileSync(path.join(d, 'x'), 'x');
    await assert.rejects(writeAtomic(d, 'zz'));
    assert.deepEqual(fs.readdirSync(dir).sort(), ['a.txt', 'sub']);
    assert.equal(fs.readFileSync(path.join(d, 'x'), 'utf8'), 'x');
    // the folder is missing: the temp file cannot be written, nothing is left
    await assert.rejects(writeAtomic(path.join(dir, 'nope', 'b.txt'), 'q'));
    assert.deepEqual(fs.readdirSync(dir).sort(), ['a.txt', 'sub']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
