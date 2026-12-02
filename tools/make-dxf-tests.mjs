#!/usr/bin/env node
/**
 * Makes the DXF test kit for the plasma table: a folder of small test parts, written by AlmostVector's own DXF exporter in every
 * file type it ships, plus a "segments" comparison made of tiny straight lines, a plain-words README.txt and a RESULTS.txt to fill
 * in. The kit answers one question on your plasma table's software: do arcs and holes arrive as true arcs and
 * circles, at the right size, closed, so that the posted program says G02 / G03 and not hundreds of G01?
 *
 *   node tools/make-dxf-tests.mjs [--out <folder>] [--no-zip]
 *
 *   release/dxf-test-kit/                    the files (--out changes the folder)
 *   release/JDVector-DXF-test-kit.zip        the same folder zipped (pure node writer from tools/pack-win.mjs)
 *
 * The parts (inches, lower-left corner at 0,0):
 *   A  plate 10 x 6, corners rounded 1/2 inch, four 1/2 inch holes 1 inch in from the corners, a 2 inch hole in the middle
 *   B  flange ring: 12 inch circle, 10 inch hole, eight 3/8 inch holes on an 11 inch bolt circle
 *   C  wavy strap: both long edges are S-curves (cubic curves in the drawing, so the exporter has to fit arcs to them)
 *   D  square 4 x 4 whose last corner is open by 0.005 inch (the exporter closes it; the "gap-left-open" file does not)
 * Each part comes as lines-arcs, polyline and lwpolyline (the exporter's profiles, src/data/dxf.json), A, B and C also as
 * "segments" (every arc and curve cut into pieces of 0.01 inch), D also as "gap-left-open". Names look like
 * A-plate-10x6__lines-arcs.dxf. buildKit() returns the files without touching the disk (the tests use it); the numbers in
 * the README are worked out from the files themselves, never typed in.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDoc, makePath, makeShapePath } from '../src/core/doc/model.js';
import { exportDXF, DXF_PROFILES, DXF_DEFAULTS } from '../src/core/io/dxf-export.js';
import { segLength, segPoint } from '../src/core/geom/seg.js';
import { subpathBounds } from '../src/core/geom/path.js';
import { zipFolder } from './pack-win.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PROFILE_ORDER = ['lines-arcs', 'polyline', 'lwpolyline'];
const CHORD = 0.01; // inches: the longest straight piece of the "segments" files
const MM = 25.4;
const KIT_NAME = 'JDVector-DXF-test-kit';

// ───────────────────────────── the parts ─────────────────────────────

const NOFILL = { fill: null };
const rect = (cx, cy, w, h, r) => makeShapePath({ kind: 'rect', cx, cy, w, h, r, rot: 0 }, NOFILL);
const hole = (cx, cy, d) => makeShapePath({ kind: 'ellipse', cx, cy, rx: d / 2, ry: d / 2, rot: 0 }, NOFILL);
const contour = (start, segs, closed = true) => makePath([{ closed, start, segs }], NOFILL);
const L = (x, y) => ({ k: 'L', p: [x, y] });
const C = (c1, c2, p) => ({ k: 'C', c1, c2, p });

/** One document: an artboard of w x h inches at 0,0 and one layer ("Cut") holding the items. */
function partDoc(name, w, h, items) {
  const doc = createDoc({ w, h, name });
  doc.layers[0].name = 'Cut';
  items.forEach((it, i) => doc.layers[0].items.push({ ...it, id: `p${i + 1}` }));
  doc.nextId = items.length + 2;
  return doc;
}

const PARTS = [
  {
    id: 'A',
    file: 'A-plate-10x6',
    title: 'Plate',
    comparison: 'segments',
    build: () =>
      partDoc('A plate', 12, 8, [
        rect(5, 3, 10, 6, 0.5),
        ...[[1, 1], [9, 1], [9, 5], [1, 5]].map(([x, y]) => hole(x, y, 0.5)),
        hole(5, 3, 2),
      ]),
  },
  {
    id: 'B',
    file: 'B-flange-12od-10id',
    title: 'Flange ring',
    comparison: 'segments',
    build: () => {
      const bolts = Array.from({ length: 8 }, (_, k) => hole(6 + 5.5 * Math.cos((k * Math.PI) / 4), 6 + 5.5 * Math.sin((k * Math.PI) / 4), 0.375));
      return partDoc('B flange', 14, 14, [hole(6, 6, 12), hole(6, 6, 10), ...bolts]);
    },
  },
  {
    id: 'C',
    file: 'C-wavy-strap',
    title: 'Wavy strap',
    comparison: 'segments',
    // bottom edge: one S-shaped cubic from (1, 1.5) to (11, 1.5); top edge: the same S shifted up 2 inches, run backwards; then the
    // whole strap is moved so that its lower-left corner is at 0, 0 like the other parts
    build: () => {
      const strap = { closed: true, start: [1, 1.5], segs: [C([4, -1], [8, 4], [11, 1.5]), L(11, 3.5), C([8, 6], [4, 1], [1, 3.5]), L(1, 1.5)] };
      const b = subpathBounds(strap);
      const mv = (p) => [p[0] - b[0], p[1] - b[1]];
      const moved = { closed: true, start: mv(strap.start), segs: strap.segs.map((s) => (s.k === 'L' ? { k: 'L', p: mv(s.p) } : { k: 'C', c1: mv(s.c1), c2: mv(s.c2), p: mv(s.p) })) };
      return partDoc('C strap', 12, 5, [makePath([moved], NOFILL)]);
    },
  },
  {
    id: 'D',
    file: 'D-square-4x4-gap',
    title: 'Square with a gap',
    comparison: 'gap-left-open',
    // four sides; the last one stops 0.005 inch short of the start
    build: () => partDoc('D square', 6, 6, [contour([0, 0], [L(4, 0), L(4, 4), L(0, 4), L(0, 0.005)], false)]),
  },
];

// ───────────────────────────── the comparison files ─────────────────────────────

/** The points after p0 that replace a segment by straight pieces no longer than `chord` (the last point is the segment's own end). */
function pieces(p0, seg, chord) {
  if (seg.k === 'L') return [[seg.p[0], seg.p[1]]];
  const n = Math.max(2, Math.ceil(segLength(p0, seg) / chord));
  const out = [];
  if (seg.k === 'A') {
    // the arc is traversed evenly in angle, so n equal steps are n equal pieces
    for (let i = 1; i < n; i++) out.push(segPoint(p0, seg, i / n));
  } else {
    // a cubic is not traversed evenly: walk a fine polyline and cut it at equal lengths
    const M = 4000;
    const dense = [];
    const run = [0];
    for (let i = 0; i <= M; i++) dense.push(segPoint(p0, seg, i / M));
    for (let i = 1; i <= M; i++) run.push(run[i - 1] + Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]));
    const total = run[M];
    let k = 0;
    for (let i = 1; i < n; i++) {
      const want = (total * i) / n;
      while (run[k + 1] < want) k++;
      const f = (want - run[k]) / (run[k + 1] - run[k]);
      out.push([dense[k][0] + (dense[k + 1][0] - dense[k][0]) * f, dense[k][1] + (dense[k + 1][1] - dense[k][1]) * f]);
    }
  }
  out.push([seg.p[0], seg.p[1]]);
  return out;
}

/** The same drawing with every arc and curve cut into straight pieces of at most `chord` inches (what a program that cannot do arcs makes). */
function asSegments(doc, chord = CHORD) {
  const copy = JSON.parse(JSON.stringify(doc));
  for (const layer of copy.layers) {
    for (const item of layer.items) {
      item.shape = null;
      item.subpaths = item.subpaths.map((sp) => {
        const segs = [];
        let p0 = sp.start;
        for (const s of sp.segs) {
          for (const p of pieces(p0, s, chord)) segs.push({ k: 'L', p });
          p0 = s.p;
        }
        return { closed: sp.closed, start: sp.start, segs };
      });
    }
  }
  return copy;
}

// ───────────────────────────── what a file holds, in shop words ─────────────────────────────

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function describe(report, kind) {
  const e = report.entities;
  const list = (...parts) => parts.filter(([n]) => n > 0).map(([n, one, many]) => plural(n, one, many)).join(', ') || 'nothing';
  if (kind === 'lines-arcs') return list([e.CIRCLE, 'circle'], [e.ARC, 'arc'], [e.LINE, 'straight line']);
  if (kind === 'polyline') return list([e.POLYLINE, 'polyline (arcs are inside it)', 'polylines (arcs are inside them)'], [e.CIRCLE, 'circle']);
  if (kind === 'lwpolyline') return list([e.LWPOLYLINE, 'light polyline (arcs are inside it)', 'light polylines (arcs are inside them)'], [e.CIRCLE, 'circle']);
  return `${plural(e.LINE, 'short straight line')} and nothing else (no arcs, no circles)`;
}

const fix = (v) => (Math.round(v * 1000) / 1000).toString();
const inchMm = (v) => `${fix(v)} in (${fix(v * MM)} mm)`;

/** Overall size of the drawn part (inches), from the document's geometry. */
function sizeOf(doc) {
  let b = null;
  for (const layer of doc.layers) {
    for (const item of layer.items) {
      for (const sp of item.subpaths) {
        const sb = subpathBounds(sp);
        b = b ? [Math.min(b[0], sb[0]), Math.min(b[1], sb[1]), Math.max(b[2], sb[2]), Math.max(b[3], sb[3])] : sb;
      }
    }
  }
  return { w: b[2] - b[0], h: b[3] - b[1], x0: b[0], y0: b[1] };
}

const WHAT = {
  A: 'a flat plate 10 x 6 in. Four rounded corners (1/2 in radius), four 1/2 in holes set in 1 in from the edges, and one 2 in hole in the middle.',
  B: 'a flange ring: 12 in across outside, a 10 in hole, and eight 3/8 in bolt holes on an 11 in bolt circle.',
  C: 'a strap with two long edges that curve like an S (they are Bezier curves in AlmostVector, so the file has to turn them into arcs).',
  D: 'a 4 x 4 in square whose last corner is open by 0.005 in (5 thousandths). The default files close that gap; the gap-left-open file keeps it.',
};

// ───────────────────────────── the kit ─────────────────────────────

const CRLF = (text) => text.replace(/\r?\n/g, '\r\n');

/** `text` broken at spaces into lines of at most `width` characters; the first line starts with `first`, the rest with `rest`. */
function wrap(text, first = '', rest = first, width = 86) {
  const out = [];
  let line = first;
  let fresh = true;
  for (const word of text.split(' ')) {
    if (!fresh && line.length + 1 + word.length > width) {
      out.push(line);
      line = rest;
      fresh = true;
    }
    line += (fresh ? '' : ' ') + word;
    fresh = false;
  }
  out.push(line);
  return out;
}

/**
 * Builds the whole kit in memory.
 * @returns {{ files: Map<string, string>, manifest: object[], dxf: string[] }} files: name -> text (DXF files, README.txt, RESULTS.txt);
 *   manifest: one row per DXF file { name, part, kind, profile, version, entities, contours, closedContours, openContours, closedGaps,
 *   warnings, widthIn, heightIn, what }; dxf: the DXF file names in the order of the README.
 */
export function buildKit() {
  const files = new Map();
  const manifest = [];
  for (const part of PARTS) {
    const doc = part.build();
    const size = sizeOf(doc);
    const make = (kind, docToWrite, opts, profileLabel, version) => {
      const { text, report } = exportDXF(docToWrite, { artboardId: 'ab1', ...opts });
      const name = `${part.file}__${kind}.dxf`;
      files.set(name, text);
      manifest.push({
        name,
        part: part.id,
        title: part.title,
        kind,
        profile: opts.profile,
        label: profileLabel,
        version,
        entities: { ...report.entities },
        contours: report.contours,
        closedContours: report.closedContours,
        openContours: report.openContours,
        closedGaps: report.closedGaps,
        warnings: [...report.warnings],
        widthIn: size.w,
        heightIn: size.h,
        what: describe(report, kind === 'gap-left-open' ? 'lines-arcs' : kind),
      });
    };
    for (const id of PROFILE_ORDER) {
      const prof = DXF_PROFILES.find((p) => p.id === id);
      make(id, doc, { profile: id }, prof.label, prof.version);
    }
    if (part.comparison === 'segments') make('segments', asSegments(doc), { profile: 'lines-arcs' }, 'Comparison: tiny straight lines (R12)', 'AC1009');
    else make('gap-left-open', doc, { profile: 'lines-arcs', gapTol: 0 }, 'Comparison: the gap is left open (R12)', 'AC1009');
  }
  const dxf = manifest.map((m) => m.name);
  files.set('README.txt', CRLF(readme(manifest)));
  files.set('RESULTS.txt', CRLF(results(manifest)));
  return { files, manifest, dxf };
}

function version() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
  } catch {
    return '';
  }
}

function readme(manifest) {
  const by = (part) => manifest.filter((m) => m.part === part);
  const lines = [];
  const add = (...t) => lines.push(...t);
  add(
    'JD VECTOR - DXF TEST KIT FOR THE PLASMA TABLE',
    '=============================================',
    ...wrap(`Made by AlmostVector ${version()}. ${manifest.length} small DXF files, all in INCHES, the lower-left corner of every part at 0,0.`),
    '',
    'WHAT THIS IS FOR',
    '----------------',
    'AlmostVector draws a hole as ONE circle and a rounded corner as ONE arc, and it keeps',
    'them that way in the DXF. These files test that on the real thing: when your plasma',
    "table's software brings them in and you post the program, are the holes and corners",
    'still true circles and arcs (G02 / G03, one line each), at the right size, with closed',
    "outlines? Or does your plasma table's software turn them into hundreds of tiny",
    'straight G01 moves?',
    'The files are test parts. You can cut them, but nobody has to.',
    '',
    'THE FOUR PARTS',
    '--------------',
  );
  for (const part of PARTS) {
    const m = by(part.id)[0];
    add(...wrap(`${WHAT[part.id]} Overall size: ${inchMm(m.widthIn)} wide, ${inchMm(m.heightIn)} high.`, `  ${part.id}  `, '     '), '');
  }
  add(
    'THREE KINDS OF DXF, ONE COMPARISON',
    '----------------------------------',
    'Every part comes in the three kinds AlmostVector can write. They draw the same part.',
    '',
    '  lines-arcs   LINE, ARC and CIRCLE (old R12 type). The plainest kind, and the one',
    '               AlmostVector writes unless you pick another.',
    '  polyline     One outline made of one POLYLINE, rounded corners kept as arcs inside it',
    '               (R12). Holes are still circles.',
    '  lwpolyline   The same with the newer light polyline (R2000). Holes are still circles.',
    '',
    'And one file that is MEANT to look bad, so you can see the difference:',
    '',
    '  segments     (A, B, C) Every arc and curve is cut into straight pieces of 0.01 in.',
    '               This is what a program does when it cannot do arcs. It is a comparison',
    '               only: do not cut it. You should see lots of G01 in its program.',
    '  gap-left-open (D) The same square but the 0.005 in gap is left open. Your plasma',
    "               table's software should complain that the outline is open. That is the right",
    '               answer: it shows why AlmostVector closes a gap that small (up to 0.01 in) by',
    '               itself.',
    '',
    'WHAT TO DO (about 20 minutes)',
    '-----------------------------',
    "1. Unzip this folder on the PC that runs your plasma table's software.",
    "2. For each file in the list at the end, bring it into your plasma table's software the",
    '   way you bring in a customer DXF. Start with A-plate-10x6__lines-arcs.dxf. If it asks',
    '   what units the file is in, choose inches. (The part of the name before the double',
    '   underscore is the part, the rest is the kind of file.)',
    '3. Do the five checks below and write the answers in RESULTS.txt (any text editor is fine, or',
    '   just tell me in a message). The kit is plain DXF and text files: it installs nothing.',
    '',
    'THE FIVE CHECKS',
    '---------------',
    '1. DOES IT COME IN?  No error, no warning, the part shows up. Copy any message word',
    '   for word (a photo of the screen is fine).',
    '2. TRUE CIRCLES AND ARCS?  Zoom in on a hole and a rounded corner and click on them',
    '   (or look at the part information, if the software lists the pieces). A true circle or arc',
    '   is picked in one click as ONE round thing and is called a circle or an arc. If it',
    '   picks one tiny straight piece, or shows corners when you zoom in, it is not true.',
    '3. RIGHT SIZE?  Measure the whole part. It should match the size above (inches; if',
    '   the software shows millimetres, multiply by 25.4). A part that is 25.4 times too big or',
    '   too small means the units were misread: write down which way and what it asked.',
    '4. THE PROGRAM.  Put the part on a nest, post it (make the G-code like for a real job)',
    '   and open the program in a text editor. Holes and rounded corners should be ONE line each',
    '   starting G02 or G03 (arc moves). Hundreds of lines starting G01 around a hole means',
    '   the arc was lost. Count the lines in the whole program, roughly, for the plate',
    '   (A) lines-arcs and for the plate segments file: that is the difference in a number.',
    '5. ALL OUTLINES CLOSED?  The software should not call any outline open. (Only the',
    '   D-square gap-left-open file is allowed to; the other three D files should be closed.)',
    '',
    'WHAT TO SEND BACK',
    '-----------------',
    '- The file NAMES that failed a check, and which check (for example:',
    '  "A-plate-10x6__polyline.dxf: check 2, the holes are lots of little lines").',
    '- Which kind worked best for you: lines-arcs, polyline or lwpolyline.',
    '- Rough line counts of the two posted programs for the plate (check 4).',
    "- Any message the software gave, word for word, and the software's version.",
    "- If the software asks anything on import (units, chaining, tolerance), what you picked.",
    '',
    'THE FILES AND WHAT EACH ONE SHOULD LOOK LIKE',
    '--------------------------------------------',
  );
  for (const part of PARTS) {
    for (const m of by(part.id)) {
      add(`${m.name}`, ...wrap(`${m.label}. In the file: ${m.what}.`, '    '));
      if (m.kind === 'gap-left-open') add(...wrap('The last side stops 0.005 in short: the software should call this outline OPEN.', '    '));
      else if (part.id === 'D') add(...wrap(`The 0.005 in gap was closed by AlmostVector (${plural(m.closedGaps, 'gap')} closed): a closed square, 4 x 4 in.`, '    '));
      else if (part.id === 'B' && m.kind !== 'segments') add(...wrap('Every outline of this part is a circle, so there is nothing to put in a polyline: the three kinds hold the same ten circles.', '    '));
      else if (part.id === 'C' && m.kind === 'lines-arcs') add(...wrap(`The two S edges are fitted with arcs that stay within ${DXF_DEFAULTS.tol} in of the curve (a thousandth).`, '    '));
      add('');
    }
  }
  add('That is all. Thank you.', '');
  return lines.join('\n');
}

function results(manifest) {
  const lines = [];
  const add = (...t) => lines.push(...t);
  add(
    'JD VECTOR - DXF TEST KIT: RESULTS',
    '=================================',
    'Fill in one block per file. Answer YES or NO, or write what happened. Leave a file',
    'out if you did not get to it. The checks are explained in README.txt.',
    '',
    'Software version:',
    'Date:',
    '',
  );
  for (const m of manifest) {
    add(
      `FILE: ${m.name}`,
      '  1 comes in without a message?  ____',
      '  2 holes / corners are true circles and arcs?  ____',
      `  3 size is ${fix(m.widthIn)} x ${fix(m.heightIn)} in?  ____`,
      '  4 posted program has G02 / G03 for them (not lots of G01)?  ____',
      `  5 outlines closed?  ____${m.kind === 'gap-left-open' ? '   (open is the right answer for this file)' : ''}${m.kind === 'segments' ? '   (2 and 4 are meant to be NO here)' : ''}`,
      '  notes:',
      '',
    );
  }
  add('Rough number of lines in the posted program:', '  A-plate-10x6__lines-arcs.dxf:', '  A-plate-10x6__segments.dxf:', '', 'Best kind (lines-arcs / polyline / lwpolyline):', '', 'Anything else:', '');
  return lines.join('\n');
}

// ───────────────────────────── writing it out ─────────────────────────────

/**
 * Writes the kit into `outDir` (emptied first) and, unless `zip` is false, zips it next to it.
 * @returns {Promise<{ outDir: string, zipFile: string | null, files: string[], manifest: object[] }>}
 */
export async function writeKit(outDir, { zip = true, zipFile = path.join(path.dirname(outDir), `${KIT_NAME}.zip`) } = {}) {
  const kit = buildKit();
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  for (const [name, text] of kit.files) fs.writeFileSync(path.join(outDir, name), text, 'latin1'); // plain ASCII, CR LF
  let zipped = null;
  if (zip) {
    fs.rmSync(zipFile, { force: true });
    await zipFolder(outDir, zipFile, KIT_NAME);
    zipped = zipFile;
  }
  return { outDir, zipFile: zipped, files: [...kit.files.keys()], manifest: kit.manifest };
}

async function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf('--out');
  const outDir = path.resolve(at >= 0 ? args[at + 1] : path.join(ROOT, 'release', 'dxf-test-kit'));
  const r = await writeKit(outDir, { zip: !args.includes('--no-zip') });
  console.log(`[dxf-kit] ${r.files.length} files in ${path.relative(ROOT, r.outDir) || r.outDir}`);
  for (const m of r.manifest) console.log(`[dxf-kit]   ${m.name.padEnd(46)} ${m.what}`);
  if (r.zipFile) console.log(`[dxf-kit] zip  ${path.relative(ROOT, r.zipFile)}  ${(fs.statSync(r.zipFile).size / 1024).toFixed(0)} KB`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`[dxf-kit] ${err && err.stack ? err.stack : err}`);
    process.exit(1);
  });
}
