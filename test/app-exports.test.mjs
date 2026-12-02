// src/app/exports.js: what File > Export makes apart from the dialogs (the dialogs and the files on disk are e2e/editor-export.mjs).
// The artboards to choose from, the picture (PNG: its size, the matrix from inches to pixels, the pHYs chunk that says how many pixels
// make an inch), and the words of the DXF report. The PNG is drawn through a recording canvas here; the real pixels are checked in the browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  artboardsOf, artboardOf, artboardLabel, exportFileName, idsOnArtboard, docOnArtboard, PNG_LIMITS, PNG_PRESETS, pngSize, pngProblem, defaultPpi, pdfPageProblem, PDF_READER_LIMIT_PT, pngMatrix, renderPngBytes, withDensity, crc32,
  fmtSmall, dxfSummary,
} from '../src/app/exports.js';
import { createDoc, makeShapePath } from '../src/core/doc/model.js';
import { exportDXF } from '../src/core/io/dxf-export.js';
import { prng } from './helpers.mjs';

// renderDoc builds Path2D objects; Node has none, and what is drawn is checked in the browser (e2e/editor-export.mjs)
globalThis.Path2D ??= class { moveTo() {} lineTo() {} arc() {} bezierCurveTo() {} closePath() {} addPath() {} };

const sheet = (extra = {}) => ({ id: 'a1', name: 'Sheet 1', x: 0, y: 0, w: 11, h: 8.5, ...extra });
const twoBoards = () => {
  const doc = createDoc({ w: 11, h: 8.5 });
  doc.artboards = [sheet({ id: 'a1', name: 'Sheet 1' }), sheet({ id: 'a2', name: 'Sheet 2', x: 20, y: 0, w: 4, h: 3 })];
  return doc;
};

// ───────────────────────────── artboards ─────────────────────────────

test('artboardsOf lists the artboards that can be written, artboardOf finds one by id or falls back to the first', () => {
  const doc = twoBoards();
  assert.deepEqual(artboardsOf(doc).map((a) => a.id), ['a1', 'a2']);
  assert.equal(artboardOf(doc, 'a2').name, 'Sheet 2');
  assert.equal(artboardOf(doc, 'nope').id, 'a1', 'an id that is not there: the first');
  assert.equal(artboardOf(doc, undefined).id, 'a1');
  assert.deepEqual(artboardsOf({ artboards: [{ id: 'x', x: 0, y: 0, w: 0, h: 5 }, { id: 'y', x: 'a', y: 0, w: 1, h: 1 }, null, sheet()] }).map((a) => a.id), ['a1'], 'no size, no numbers, no artboard');
  assert.deepEqual(artboardsOf({}), []);
  assert.equal(artboardOf({}, 'a1'), null);
});

test('artboardLabel names the artboard and its size in the display units', () => {
  assert.equal(artboardLabel(sheet(), { units: 'frac' }), 'Sheet 1 (11" x 8 1/2")');
  assert.equal(artboardLabel(sheet({ name: '', w: 10, h: 5 }), { units: 'mm' }), 'Artboard (254 mm x 127 mm)');
});

test('exportFileName: the drawing\'s own name, plus the artboard\'s name for the second of several artboards', () => {
  const doc = twoBoards();
  assert.equal(exportFileName('bracket.dxf', doc, 'a1'), 'bracket.dxf');
  assert.equal(exportFileName('bracket.dxf', doc, 'a2'), 'bracket - Sheet 2.dxf');
  assert.equal(exportFileName('bracket.dxf', doc, undefined), 'bracket.dxf');
  assert.equal(exportFileName('bracket.png', createDoc({ w: 4, h: 4 }), 'whatever'), 'bracket.png', 'one artboard: never a suffix');
  const odd = twoBoards();
  odd.artboards[1].name = 'Level 2 / Roof';
  assert.equal(exportFileName('M-101.svg', odd, 'a2'), 'M-101 - Level 2 - Roof.svg', 'safe as a Windows file name');
});

// ───────────────────────────── what is on an artboard ─────────────────────────────

/** Two sheets side by side with a part on each, one that straddles the gap, one hidden, one on a hidden layer. */
function sheetsWithParts() {
  const doc = twoBoards(); // a1: (0,0) 11 x 8.5, a2: (20,0) 4 x 3
  const part = (id, cx, cy, extra = {}) => ({ ...makeShapePath({ kind: 'rect', cx, cy, w: 2, h: 1, r: 0, rot: 0 }), id, ...extra });
  doc.layers[0].items.push(
    part('p1', 3, 3),
    part('p2', 22, 1.5),
    part('p3', 15.5, 3), // [14.5, 16.5]: between the sheets, on neither
    part('p4', 10.5, 3), // [9.5, 11.5]: reaches over the right edge of sheet 1
    part('p5', 5, 5, { hidden: true }),
  );
  doc.layers.push({ id: 'L9', name: 'Marks', color: '#000000', visible: false, locked: false, items: [part('p6', 4, 4)] });
  doc.nextId = 12;
  return doc;
}

test('idsOnArtboard: with one artboard there is no list (everything is on it); with several, the visible objects that touch the chosen one', () => {
  assert.equal(idsOnArtboard(createDoc({ w: 11, h: 8.5 }), undefined), null);
  const doc = sheetsWithParts();
  assert.deepEqual(idsOnArtboard(doc, 'a1'), ['p1', 'p4'], 'sheet 1: its part and the one that reaches over its edge; not sheet 2\'s, not the stray, not the hidden ones');
  assert.deepEqual(idsOnArtboard(doc, 'a2'), ['p2']);
  assert.deepEqual(idsOnArtboard(doc, 'nope'), ['p1', 'p4'], 'an id that is not there: the first artboard');
});

test('idsOnArtboard: an object that only shares an edge with the artboard is on it; a group counts as one object', () => {
  const doc = twoBoards();
  const edge = { ...makeShapePath({ kind: 'rect', cx: 12, cy: 1, w: 2, h: 1, r: 0, rot: 0 }), id: 'p1' }; // [11, 13]: its left edge is sheet 1's right edge
  const near = { ...makeShapePath({ kind: 'rect', cx: 13, cy: 1, w: 1.99, h: 1, r: 0, rot: 0 }), id: 'p2' }; // [12.005, 13.995]: not touching
  const inA = { ...makeShapePath({ kind: 'rect', cx: 1, cy: 1, w: 1, h: 1, r: 0, rot: 0 }), id: 'p3' };
  const inB = { ...makeShapePath({ kind: 'rect', cx: 22, cy: 1, w: 1, h: 1, r: 0, rot: 0 }), id: 'p4' };
  doc.layers[0].items.push(edge, near, { id: 'g5', type: 'group', name: 'Pair', hidden: false, locked: false, items: [inA, inB] });
  doc.nextId = 10;
  assert.deepEqual(idsOnArtboard(doc, 'a1'), ['p1', 'g5'], 'the shared edge counts; the group touches both sheets, so it is on both');
  assert.deepEqual(idsOnArtboard(doc, 'a2'), ['g5']);
});

test('docOnArtboard: the same document with one artboard, else a copy whose layers hold only what idsOnArtboard lists (the original is not touched)', () => {
  const single = createDoc({ w: 11, h: 8.5 });
  assert.equal(docOnArtboard(single, undefined), single);
  const doc = sheetsWithParts();
  const before = JSON.stringify(doc);
  const cut = docOnArtboard(doc, 'a2');
  assert.deepEqual(cut.layers.map((l) => l.items.map((i) => i.id)), [['p2'], []]);
  assert.deepEqual(cut.layers.map((l) => l.id), doc.layers.map((l) => l.id), 'the layers themselves are all still there');
  assert.equal(JSON.stringify(doc), before);
});

test('with several artboards the DXF and SVG of one hold only its objects, measured from its own corner (the exporters take the id list)', async () => {
  const { exportSVG } = await import('../src/core/io/svg-export.js');
  const doc = sheetsWithParts();
  const ids = idsOnArtboard(doc, 'a2');
  const dxf = exportDXF(doc, { artboardId: 'a2', ids });
  assert.equal(dxf.report.contours, 1);
  assert.match(dxf.text, /\$EXTMIN\s+10\s+1(?:\.0+)?\s+20\s+1(?:\.0+)?\s/, 'the part at x 21..23, y 1..2 starts at (1, 1) from the corner of sheet 2 (20, 0)');
  assert.match(dxf.text, /\$EXTMAX\s+10\s+3(?:\.0+)?\s+20\s+2(?:\.0+)?\s/);
  assert.equal(exportDXF(doc, { artboardId: 'a2' }).report.contours, 4, 'without the list every visible object of the drawing is written');
  const svg = exportSVG(doc, { artboardId: 'a2', ids });
  assert.equal((svg.match(/<path/g) || []).length, 1, 'one path in the page of sheet 2');
  assert.equal((exportSVG(doc, { artboardId: 'a2' }).match(/<path/g) || []).length, 4);
});

// ───────────────────────────── PNG: size, limits, matrix ─────────────────────────────

test('pngSize: the artboard at the resolution, rounded to whole pixels, at least one', () => {
  assert.deepEqual(pngSize(sheet(), 72), { w: 792, h: 612 });
  assert.deepEqual(pngSize(sheet(), 300), { w: 3300, h: 2550 });
  assert.deepEqual(pngSize(sheet({ w: 8.3333, h: 1 / 3 }), 150), { w: 1250, h: 50 });
  assert.deepEqual(pngSize(sheet({ w: 0.001, h: 0.001 }), 1), { w: 1, h: 1 });
  assert.deepEqual(PNG_PRESETS.map((p) => p.ppi), [72, 150, 300]);
});

test('pngProblem: nothing for a picture that can be made, a sentence that says what to change for one that can not', () => {
  assert.equal(pngProblem(sheet(), 300), '');
  assert.equal(pngProblem(sheet(), 72), '');
  assert.match(pngProblem(sheet(), 0), /whole number from 1 to 2,400/);
  assert.match(pngProblem(sheet(), NaN), /whole number from 1 to 2,400/);
  assert.match(pngProblem(sheet(), 5000), /whole number from 1 to 2,400/);
  // a long sheet: a side above 16,384 pixels
  const long = pngProblem(sheet({ w: 120, h: 60 }), 150);
  assert.match(long, /18,000 x 9,000 pixels/);
  assert.match(long, /16,384 pixels at the most/);
  assert.match(long, /lower resolution/);
  // under the side limit but too many pixels in all: 36 x 48 in at 300 ppi is 10,800 x 14,400 = 156 million
  const many = pngProblem(sheet({ w: 36, h: 48 }), 300);
  assert.match(many, /10,800 x 14,400 pixels, 156 million in all/);
  assert.match(many, /100 million is the most/);
  assert.equal(pngProblem(sheet({ w: 36, h: 48 }), 150), '', '150 ppi of the same sheet is 5,400 x 7,200 = 39 million: fine');
  assert.equal(PNG_LIMITS.side, 16384);
});

test('defaultPpi: the largest of 300, 150 and 72 pixels per inch whose picture can be made, for the artboard asked for', () => {
  assert.equal(defaultPpi(sheet()), 300, 'a letter sheet: 3,300 x 2,550');
  assert.equal(defaultPpi(sheet({ w: 24, h: 18 })), 300, '7,200 x 5,400 is 38.9 million pixels');
  assert.equal(defaultPpi(sheet({ w: 36, h: 48 })), 150, '300 ppi would be 155 million pixels, 150 ppi 39 million');
  assert.equal(defaultPpi(sheet({ w: 120, h: 60 })), 72, 'a 5\' x 10\' sheet: 150 ppi makes a side of 18,000 pixels, 72 ppi 8,640 x 4,320');
  assert.equal(defaultPpi(sheet({ w: 96, h: 48 })), 72, '150 ppi would be 14,400 x 7,200 = 103.7 million pixels, one over the limit of 100 million');
  assert.equal(defaultPpi(sheet({ w: 300, h: 300 })), 72, 'when even 72 is too big the dialog starts on 72 and says why (a lower custom resolution is one click away)');
  assert.ok(pngProblem(sheet({ w: 300, h: 300 }), 72) !== '');
  for (const ab of [sheet(), sheet({ w: 36, h: 48 }), sheet({ w: 120, h: 60 }), sheet({ w: 0.5, h: 0.5 })]) {
    assert.equal(pngProblem(ab, defaultPpi(ab)), '', 'what it starts on can be made');
  }
  assert.equal(defaultPpi(sheet({ w: 0.5, h: 0.5 })), 300, 'a tiny artboard still starts on 300');
  assert.deepEqual(PNG_PRESETS.map((p) => p.ppi).sort((a, b) => a - b), [72, 150, 300], 'the three it chooses between are the three presets');
});

test('pdfPageProblem: nothing up to 200 inches (14,400 points) on a side, else the words that say what the limit is and how large the page is', () => {
  assert.equal(PDF_READER_LIMIT_PT, 14400);
  assert.equal(pdfPageProblem(sheet()), '', 'a letter sheet');
  assert.equal(pdfPageProblem(sheet({ w: 200, h: 100 })), '', '200 inches is 14,400 points: allowed');
  assert.equal(pdfPageProblem(sheet({ w: 120, h: 60 })), '', 'a 5\' x 10\' sheet');
  const text = pdfPageProblem(sheet({ w: 250, h: 40 }), { units: 'frac' });
  assert.equal(text, 'The page is 250" x 40" (18,000 x 2,880 points). Some PDF readers cannot show a page larger than 200" (14,400 points) on a side.',
    'sizes in the display unit, joined with " x " like the artboard list; a paragraph of a message box, so it keeps its stop; the box around it says the file was saved');
  assert.equal(pdfPageProblem(sheet({ w: 250, h: 40 })), text, 'no preferences: the shop\'s inches');
  assert.doesNotMatch(text, /saved anyway/, 'the intro of the box ("<file> was saved, but:") says that');
  assert.equal(pdfPageProblem(sheet({ w: 250, h: 40 }), { units: 'mm' }),
    'The page is 6350 mm x 1016 mm (18,000 x 2,880 points). Some PDF readers cannot show a page larger than 5080 mm (14,400 points) on a side.', 'millimeters when the program shows millimeters');
  assert.equal(pdfPageProblem(sheet({ w: 250, h: 40 }), { units: 'pt' }),
    'The page is 18000 pt x 2880 pt. Some PDF readers cannot show a page larger than 14400 pt on a side.', 'points: said once, not twice');
  assert.notEqual(pdfPageProblem(sheet({ w: 10, h: 200.5 })), '', 'the tall side counts too');
  assert.equal(pdfPageProblem(null), '');
  assert.equal(pdfPageProblem({ w: NaN, h: 3 }), '');
});

test('pngMatrix: inches (Y up) to pixels (Y down), the artboard\'s bottom-left corner at the picture\'s bottom-left', () => {
  const ab = sheet({ x: 2, y: 3, w: 4, h: 2 });
  const size = pngSize(ab, 100);
  const m = pngMatrix(ab, size);
  const at = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  assert.deepEqual(at(2, 3), [0, 200], 'bottom-left of the artboard -> bottom-left pixel');
  assert.deepEqual(at(6, 5), [400, 0], 'top-right of the artboard -> top-right pixel');
  assert.deepEqual(at(4, 4), [200, 100]);
  // a size that rounded: the artboard still fills the picture exactly
  const odd = sheet({ w: 3.333, h: 1.111 });
  const s2 = pngSize(odd, 72);
  const m2 = pngMatrix(odd, s2);
  assert.ok(Math.abs(m2[0] * odd.w - s2.w) < 1e-9 && Math.abs(-m2[3] * odd.h - s2.h) < 1e-9);
});

// ───────────────────────────── PNG: the pHYs chunk ─────────────────────────────

/** A real PNG (RGBA, filter 0 on every row), built here with zlib. */
function makePng(w, h, extraChunks = []) {
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(h * (1 + w * 4), 0);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set([x * 40, y * 40, 100, 255], y * (1 + w * 4) + 1 + x * 4);
  const idat = chunk('IDAT', zlib.deflateSync(raw));
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), ...extraChunks.map(([t, d]) => chunk(t, d)), idat, chunk('IEND', Buffer.alloc(0))]));
}
/** The chunks of a PNG: [{ type, data }]. */
function chunksOf(png) {
  const b = Buffer.from(png);
  const out = [];
  for (let at = 8; at < b.length;) {
    const len = b.readUInt32BE(at);
    out.push({ type: b.toString('latin1', at + 4, at + 8), data: b.subarray(at + 8, at + 8 + len), crc: b.readUInt32BE(at + 8 + len), body: b.subarray(at + 4, at + 8 + len) });
    at += 12 + len;
  }
  return out;
}

test('crc32 is the CRC-32 PNG uses (the check value of "123456789" is cbf43926)', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')).toString(16), 'cbf43926');
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test('withDensity puts a pHYs chunk after IHDR that says how many pixels make an inch, with a right checksum', () => {
  const png = makePng(3, 2);
  const out = withDensity(png, 300);
  const chunks = chunksOf(out);
  assert.deepEqual(chunks.map((c) => c.type), ['IHDR', 'pHYs', 'IDAT', 'IEND']);
  const phys = chunks[1];
  assert.equal(phys.data.length, 9);
  assert.equal(phys.data.readUInt32BE(0), 11811, '300 ppi = 11811 pixels per metre');
  assert.equal(phys.data.readUInt32BE(4), 11811);
  assert.equal(phys.data[8], 1, 'the unit is the metre');
  for (const c of chunks) assert.equal(c.crc, crc32(c.body), `${c.type} has a right checksum`);
  assert.deepEqual(chunks.filter((c) => c.type !== 'pHYs').map((c) => c.crc), chunksOf(png).map((c) => c.crc), 'the other chunks are untouched');
});

test('withDensity replaces a pHYs the file already has, and leaves what is not a PNG alone', () => {
  const had = Buffer.alloc(9);
  had.writeUInt32BE(2835, 0);
  had.writeUInt32BE(2835, 4);
  had[8] = 1;
  const png = makePng(2, 2, [['pHYs', had], ['tEXt', Buffer.from('Comment\0hello')]]);
  const out = withDensity(png, 72);
  const types = chunksOf(out).map((c) => c.type);
  assert.deepEqual(types, ['IHDR', 'pHYs', 'pHYs', 'tEXt', 'IDAT', 'IEND'].filter((t, i, a) => a.indexOf(t) === i || t !== 'pHYs'), 'one pHYs, the others kept');
  assert.equal(types.filter((t) => t === 'pHYs').length, 1);
  assert.equal(chunksOf(out).find((c) => c.type === 'pHYs').data.readUInt32BE(0), 2835, '72 ppi = 2835 pixels per metre');
  const junk = new Uint8Array([1, 2, 3, 4, 5]);
  assert.equal(withDensity(junk, 300), junk, 'not a PNG: the same bytes');
  assert.equal(withDensity(png, 0), png, 'no resolution: unchanged');
});

test('withDensity: a PNG with the chunk is still read by an independent decoder (Pillow), at the size and density asked for', { skip: spawnSync('python3', ['-c', 'import PIL']).status !== 0 && 'Pillow is not installed' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jdv-png-'));
  try {
    const file = path.join(dir, 'a.png');
    fs.writeFileSync(file, withDensity(makePng(5, 4), 150));
    const r = spawnSync('python3', ['-I', '-c', 'import sys, json\nfrom PIL import Image\nim = Image.open(sys.argv[1]); im.load()\nprint(json.dumps({"size": im.size, "dpi": im.info.get("dpi"), "px": list(im.getpixel((2, 1)))}))', file], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const info = JSON.parse(r.stdout);
    assert.deepEqual(info.size, [5, 4]);
    // the file stores whole pixels per metre (5906 for 150 ppi), so the density reads back within 0.0127 ppi of what was asked
    assert.ok(Math.abs(info.dpi[0] - 150) < 0.0127 && Math.abs(info.dpi[1] - 150) < 0.0127, `dpi ${info.dpi}`);
    assert.deepEqual(info.px, [80, 40, 100, 255], 'the pixels are the ones that were written');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('withDensity survives a damaged tail (a truncated chunk is kept as it is)', () => {
  const png = makePng(2, 2);
  const cut = png.subarray(0, png.length - 7);
  const out = withDensity(cut, 300);
  assert.equal(out.length, cut.length + 21);
  assert.deepEqual(chunksOf(out.subarray(0, 33 + 21)).map((c) => c.type), ['IHDR', 'pHYs']);
});

// ───────────────────────────── PNG: renderPngBytes through a recording canvas ─────────────────────────────

/** A canvas that records what is asked of it and hands back a real PNG. */
function recordingCanvas() {
  const calls = [];
  const rec = {
    calls,
    makeCanvas(w, h) {
      calls.push(['canvas', w, h]);
      const ctx = new Proxy({}, {
        get: (_t, name) => {
          if (name === 'save' || name === 'restore' || name === 'fillRect' || name === 'setTransform' || name === 'fill' || name === 'stroke' || name === 'setLineDash') return (...a) => calls.push([name, ...a]);
          return undefined;
        },
        set: (_t, name, value) => { calls.push(['set', name, value]); return true; },
      });
      return {
        getContext: () => ctx,
        convertToBlob: async ({ type }) => {
          calls.push(['blob', type]);
          return new Blob([makePng(w, h)], { type });
        },
      };
    },
  };
  return rec;
}
const drawing = () => {
  const doc = createDoc({ w: 4, h: 2 });
  const s = createDoc({ w: 4, h: 2 });
  void s;
  doc.layers[0].items.push({ ...makeShapePath({ kind: 'rect', cx: 1, cy: 1, w: 1, h: 1, r: 0, rot: 0 }, { fill: { color: '#cc0000', opacity: 1 }, stroke: null, opacity: 1 }), id: 'p1' });
  return doc;
};

test('renderPngBytes: a canvas of the right size, the artboard matrix, the drawing painted, a PNG that says its ppi', async () => {
  const rec = recordingCanvas();
  const doc = drawing();
  const bytes = await renderPngBytes(doc, { ppi: 100 }, { makeCanvas: rec.makeCanvas });
  assert.deepEqual(rec.calls[0], ['canvas', 400, 200]);
  assert.deepEqual(rec.calls.find((c) => c[0] === 'setTransform'), ['setTransform', 100, 0, 0, -100, 0, 200]);
  assert.ok(rec.calls.some((c) => c[0] === 'fill'), 'the rectangle was painted');
  assert.ok(!rec.calls.some((c) => c[0] === 'fillRect'), 'transparent: no ground painted');
  assert.deepEqual(rec.calls.find((c) => c[0] === 'blob'), ['blob', 'image/png']);
  const chunks = chunksOf(bytes);
  assert.deepEqual(chunks.map((c) => c.type), ['IHDR', 'pHYs', 'IDAT', 'IEND']);
  assert.equal(chunks[1].data.readUInt32BE(0), Math.round(100 / 0.0254));
});

test('renderPngBytes: a white ground is painted first, over the whole picture', async () => {
  const rec = recordingCanvas();
  await renderPngBytes(drawing(), { ppi: 50, background: 'white' }, { makeCanvas: rec.makeCanvas });
  const fillAt = rec.calls.findIndex((c) => c[0] === 'fillRect');
  assert.ok(fillAt >= 0 && fillAt < rec.calls.findIndex((c) => c[0] === 'fill'), 'the ground comes before the drawing');
  assert.deepEqual(rec.calls[fillAt], ['fillRect', 0, 0, 200, 100]);
  assert.deepEqual(rec.calls[fillAt - 1], ['set', 'fillStyle', '#ffffff']);
});

test('renderPngBytes: the chosen artboard, a picture too big, no artboard at all: a sentence, never a canvas', async () => {
  const rec = recordingCanvas();
  const doc = twoBoards();
  await renderPngBytes(doc, { artboardId: 'a2', ppi: 10 }, { makeCanvas: rec.makeCanvas });
  assert.deepEqual(rec.calls[0], ['canvas', 40, 30], 'Sheet 2 is 4 x 3 in');
  assert.deepEqual(rec.calls.find((c) => c[0] === 'setTransform'), ['setTransform', 10, 0, 0, -10, -200, 30], 'its bottom-left corner (20, 0) is the picture\'s');
  const big = recordingCanvas();
  await assert.rejects(renderPngBytes(createDoc({ w: 120, h: 60 }), { ppi: 300 }, { makeCanvas: big.makeCanvas }), /16,384 pixels at the most/);
  assert.equal(big.calls.length, 0, 'no canvas was made for it');
  await assert.rejects(renderPngBytes({ artboards: [], layers: [] }, { ppi: 72 }, { makeCanvas: big.makeCanvas }), /no artboard/);
  const noContext = { makeCanvas: () => ({ getContext: () => null }) };
  await assert.rejects(renderPngBytes(drawing(), { ppi: 72 }, noContext), /could not make a picture that large/);
  const noBlob = { makeCanvas: () => ({ getContext: () => ({ save() {}, restore() {}, setTransform() {} }), convertToBlob: async () => null }) };
  await assert.rejects(renderPngBytes(createDoc({ w: 1, h: 1 }), { ppi: 72 }, noBlob), /could not make a picture that large/);
});

// ───────────────────────────── the DXF report ─────────────────────────────

test('fmtSmall: the digits a small distance needs, in the display units', () => {
  assert.equal(fmtSmall(0.0008, { units: 'frac' }), '0.0008"');
  assert.equal(fmtSmall(0.001, { units: 'dec' }), '0.001"');
  assert.equal(fmtSmall(0, { units: 'dec' }), '0"');
  assert.equal(fmtSmall(0.00123456, null), '0.00123"');
  assert.equal(fmtSmall(0.0008, { units: 'mm' }), '0.0203 mm');
  assert.equal(fmtSmall(0.5, { units: 'mm' }), '12.7 mm');
  assert.equal(fmtSmall(0.01, { units: 'pt' }), '0.72 pt');
  assert.equal(fmtSmall(NaN, { units: 'dec' }), '0"');
});

test('dxfSummary lists what is in the file in the shop\'s words: only parts that are there, but outlines and gaps always', () => {
  const report = { entities: { LINE: 40, ARC: 8, CIRCLE: 3, POLYLINE: 0, LWPOLYLINE: 0 }, contours: 10, closedContours: 9, openContours: 1, closedGaps: 2, fittedCubics: 0, maxDeviation: 0, warnings: [] };
  const { rows, notes } = dxfSummary(report, { prefs: { units: 'frac' }, gapTol: 0.01 });
  assert.deepEqual(rows, [['Circles', '3'], ['Arcs', '8'], ['Lines', '40'], ['Closed outlines', '9'], ['Open outlines', '1'], ['Gaps closed', '2']]);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].severity, 'Note');
  assert.match(notes[0].text, /^1 outline is open: lines, not closed parts\./);
  assert.match(notes[0].text, /Object > Path > Close, or raise Close gaps under \(now 0\.01"\) and export again\.$/);
});

test('dxfSummary: curves that were cut into arcs and lines say how far they stray; polylines have their own rows', () => {
  const report = { entities: { LINE: 0, ARC: 0, CIRCLE: 0, POLYLINE: 0, LWPOLYLINE: 5 }, contours: 5, closedContours: 5, openContours: 0, closedGaps: 0, fittedCubics: 12, maxDeviation: 0.00071, warnings: ['A contour with bad numbers or no length was left out.'] };
  const { rows, notes } = dxfSummary(report, { prefs: { units: 'dec' } });
  assert.deepEqual(rows, [['Light polylines', '5'], ['Closed outlines', '5'], ['Open outlines', '0'], ['Gaps closed', '0'], ['Curves cut into arcs and lines', '12'], ['Largest curve deviation', '0.00071"']]);
  assert.deepEqual(notes, [{ severity: 'Warning', text: 'A contour with bad numbers or no length was left out.' }]);
  const poly = dxfSummary({ entities: { POLYLINE: 2 }, contours: 2, closedContours: 2, openContours: 0 }, {});
  assert.deepEqual(poly.rows[0], ['Polylines', '2']);
});

test('dxfSummary: an empty file says so, and several open outlines are counted in the plural', () => {
  const empty = dxfSummary({ entities: {}, contours: 0, closedContours: 0, openContours: 0, closedGaps: 0, warnings: [] }, {});
  assert.equal(empty.notes.length, 1);
  assert.match(empty.notes[0].text, /^The file is empty: the drawing has no visible paths\./);
  assert.deepEqual(dxfSummary(null, {}).rows.slice(0, 1), [['Closed outlines', '0']], 'no report: zeros, no crash');
  const open = dxfSummary({ entities: { LINE: 6 }, contours: 3, closedContours: 0, openContours: 3 }, { gapTol: null });
  assert.match(open.notes[0].text, /^3 outlines are open: lines, not closed parts\. .* Close them with Object > Path > Close and export again\.$/);
});

test('dxfSummary: an empty file of one artboard of several says that no object touches it', () => {
  const empty = dxfSummary({ entities: {}, contours: 0, closedContours: 0, openContours: 0, closedGaps: 0, fittedCubics: 0, maxDeviation: 0, warnings: [] }, { scoped: true });
  assert.deepEqual(empty.notes, [{ severity: 'Note', text: 'The file is empty: no visible object touches this artboard. Hidden layers and hidden objects are not exported.' }]);
  const whole = dxfSummary({ entities: {}, contours: 0 }, { scoped: false });
  assert.match(whole.notes[0].text, /the drawing has no visible paths/);
});

test('dxfSummary reads a real report from exportDXF', () => {
  const doc = createDoc({ w: 8, h: 6 });
  const style = { fill: null, stroke: { color: '#000000', width: 1 / 72 } };
  doc.layers[0].items.push(
    { ...makeShapePath({ kind: 'ellipse', cx: 2, cy: 2, rx: 0.5, ry: 0.5, rot: 0 }, style), id: 'p1' },
    { ...makeShapePath({ kind: 'rect', cx: 5, cy: 3, w: 2, h: 1, r: 0, rot: 0 }, style), id: 'p2' },
    { ...makeShapePath({ kind: 'line', x1: 0, y1: 0, x2: 1, y2: 1 }, style), id: 'p3' },
  );
  doc.nextId = 4;
  const { report } = exportDXF(doc, {});
  const { rows } = dxfSummary(report, { prefs: { units: 'frac' } });
  const get = (k) => rows.find((r) => r[0] === k)?.[1];
  assert.equal(get('Circles'), '1');
  assert.equal(get('Lines'), '5', 'four sides of the rectangle and the line');
  assert.equal(get('Closed outlines'), '2');
  assert.equal(get('Open outlines'), '1');
  assert.equal(get('Arcs'), undefined, 'no arcs in this file: no row');
});

test('the PNG limits agree with each other: the biggest square picture is under both limits', () => {
  const side = Math.floor(Math.sqrt(PNG_LIMITS.pixels));
  assert.ok(side < PNG_LIMITS.side);
  const rng = prng(7);
  for (let i = 0; i < 50; i++) {
    const ab = sheet({ w: 1 + rng() * 150, h: 1 + rng() * 150 });
    const ppi = Math.floor(1 + rng() * 600);
    const { w, h } = pngSize(ab, ppi);
    const problem = pngProblem(ab, ppi);
    assert.equal(problem === '', w <= PNG_LIMITS.side && h <= PNG_LIMITS.side && w * h <= PNG_LIMITS.pixels, `${ab.w} x ${ab.h} at ${ppi}: ${w} x ${h}`);
  }
});
