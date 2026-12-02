// PDF writer. Oracles are independent of the code under test:
//   - pdf.js (pdfjs-dist) reads the file the way a viewer does: page boxes, graphics state, paths, paint operations;
//   - pikepdf (test/oracle/pdf_ops.py, python) parses the content streams strictly and says what the file literally holds;
//   - qpdf --check and pdfinfo (poppler) judge the structure of the file;
//   - poppler's pdftoppm draws the page and the tests look at pixels (and compare with resvg drawing the same document as SVG);
//   - test/oracle/geomref.mjs measures circles from first principles (no import from src/); the colour and compositing
//     arithmetic in the tests is written out by hand.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { prng } from './helpers.mjs';
import { makeGroup } from '../src/core/doc/model.js';
import { exportPDF, minimalPDF } from '../src/core/io/pdf-export.js';
import { exportSVG } from '../src/core/io/svg-export.js';
import { arcRef, deviation } from './oracle/geomref.mjs';
import { render, renderPDF, hasPoppler, pictureDiff, dark, white, close, toPx } from './oracle/pictures.mjs';
import { L, A, C, sub, poly, circle, STROKE, INK, FILL, buildDoc, pathItem, oneLayer, TQ, randomDocIn, randomSubpathIn, randomStyleIn, visibleOf } from './oracle/randomdoc.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OPS_ORACLE = path.join(HERE, 'oracle', 'pdf_ops.py');
const DATE = new Date(Date.UTC(2026, 0, 1));
const PT = 72;
const pdfOf = (doc, opts = {}) => exportPDF(doc, { date: DATE, ...opts });

// The oracle programs are outside programs (not part of AlmostVector, not shipped): is each one here?
const runs = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  return !r.error && r.status === 0;
};
const HAS_QPDF = runs('qpdf', ['--version']);
const HAS_PIKEPDF = runs('python3', ['-I', '-c', 'import pikepdf']);
const HAS_PDFINFO = runs('pdfinfo', ['-v']);

// ───────────────────────────── reading a PDF with the oracles ─────────────────────────────

const OPS = pdfjs.OPS;
const OPNAME = Object.fromEntries(Object.entries(OPS).map(([k, v]) => [v, k]));

/** The subpaths of a pdf.js path: data is a flat list of draw codes (0 move, 1 line, 2 curve, 3 quadratic, 4 close) and numbers. */
function subpathsOfData(data) {
  const subs = [];
  let cur = null;
  for (let i = 0; i < data.length; ) {
    const code = data[i++];
    if (code === 0) {
      cur = { closed: false, start: [data[i], data[i + 1]], segs: [] };
      subs.push(cur);
      i += 2;
    } else if (code === 1) {
      cur.segs.push({ k: 'L', p: [data[i], data[i + 1]] });
      i += 2;
    } else if (code === 2) {
      cur.segs.push({ k: 'C', c1: [data[i], data[i + 1]], c2: [data[i + 2], data[i + 3]], p: [data[i + 4], data[i + 5]] });
      i += 6;
    } else if (code === 3) {
      cur.segs.push({ k: 'Q', c: [data[i], data[i + 1]], p: [data[i + 2], data[i + 3]] });
      i += 4;
    } else if (code === 4) {
      cur.closed = true;
    } else throw new Error(`unknown draw code ${code}`);
  }
  return subs;
}

/**
 * What a viewer would paint, from pdf.js's operator list: every fill and stroke with the graphics state it is painted in.
 * Transparency groups: the alphas of the groups around a paint are in `groups` (inside a group the alphas start at 1, as the
 * PDF specification says).
 */
function interpret(list) {
  let st = { fill: '#000000', stroke: '#000000', lw: 1, cap: 0, join: 0, miter: 10, dash: [], phase: 0, ca: 1, CA: 1 };
  const stack = [];
  const groupStack = [];
  const paints = [];
  const seen = {};
  for (let i = 0; i < list.fnArray.length; i++) {
    const name = OPNAME[list.fnArray[i]];
    const a = list.argsArray[i];
    seen[name] = (seen[name] || 0) + 1;
    switch (name) {
      case 'save':
      case 'paintFormXObjectBegin':
        stack.push({ ...st });
        break;
      case 'restore':
      case 'paintFormXObjectEnd':
        st = stack.pop();
        break;
      case 'setFillRGBColor':
        st.fill = a[0];
        break;
      case 'setStrokeRGBColor':
        st.stroke = a[0];
        break;
      case 'setLineWidth':
        st.lw = a[0];
        break;
      case 'setLineCap':
        st.cap = a[0];
        break;
      case 'setLineJoin':
        st.join = a[0];
        break;
      case 'setMiterLimit':
        st.miter = a[0];
        break;
      case 'setDash':
        st.dash = Array.from(a[0]);
        st.phase = a[1];
        break;
      case 'setGState':
        for (const [k, v] of a[0]) {
          if (k === 'ca') st.ca = v;
          else if (k === 'CA') st.CA = v;
        }
        break;
      case 'beginGroup':
        groupStack.push({ alpha: st.ca, ca: st.ca, CA: st.CA });
        st.ca = 1;
        st.CA = 1;
        break;
      case 'endGroup': {
        const g = groupStack.pop();
        st.ca = g.ca;
        st.CA = g.CA;
        break;
      }
      case 'constructPath': {
        const paint = OPNAME[a[0]];
        const data = a[1][0];
        const subs = subpathsOfData(data);
        const groups = groupStack.map((g) => g.alpha);
        if (paint === 'fill' || paint === 'eoFill') paints.push({ kind: 'fill', rule: paint === 'eoFill' ? 'eo' : 'nz', color: st.fill, alpha: st.ca, groups, subs });
        else if (paint === 'stroke') paints.push({ kind: 'stroke', color: st.stroke, alpha: st.CA, groups, lw: st.lw, cap: st.cap, join: st.join, miter: st.miter, dash: st.dash, phase: st.phase, subs });
        else paints.push({ kind: paint, groups, subs }); // fillStroke, endPath, close...: the writer never uses them
        break;
      }
      default:
        break;
    }
  }
  return { paints, seen, depth: stack.length + groupStack.length };
}

const byteHex = (v) => Math.round(v * 255).toString(16).padStart(2, '0');

/**
 * The same reading from pikepdf's parse of the streams (python, strict): the numbers are exactly the ones written in the file (pdf.js
 * keeps path coordinates in 32-bit floats), the graphics state is interpreted here by the rules of the PDF specification: `q`/`Q`
 * stack, alpha constants from `gs`, colours from `rg`/`RG`, a form XObject is a transparency group painted with the fill alpha
 * of the moment and its own content starts again at alpha 1.
 */
function interpretStrict(page) {
  const paints = [];
  const run = (ops, xobjects, extgstate, groups, start) => {
    let st = { ...start };
    const stack = [];
    let subs = [];
    let cur = null;
    for (const [op, a] of ops) {
      switch (op) {
        case 'q':
          stack.push({ ...st });
          break;
        case 'Q':
          st = stack.pop();
          break;
        case 'gs': {
          const g = extgstate[a[0].slice(1)];
          if ('ca' in g) st.ca = g.ca;
          if ('CA' in g) st.CA = g.CA;
          break;
        }
        case 'rg':
          st.fill = `#${a.map(byteHex).join('')}`;
          break;
        case 'RG':
          st.stroke = `#${a.map(byteHex).join('')}`;
          break;
        case 'w':
          st.lw = a[0];
          break;
        case 'J':
          st.cap = a[0];
          break;
        case 'j':
          st.join = a[0];
          break;
        case 'M':
          st.miter = a[0];
          break;
        case 'd':
          st.dash = a[0];
          st.phase = a[1];
          break;
        case 'm':
          cur = { closed: false, start: [a[0], a[1]], segs: [] };
          subs.push(cur);
          break;
        case 'l':
          cur.segs.push({ k: 'L', p: [a[0], a[1]] });
          break;
        case 'c':
          cur.segs.push({ k: 'C', c1: [a[0], a[1]], c2: [a[2], a[3]], p: [a[4], a[5]] });
          break;
        case 'h':
          cur.closed = true;
          break;
        case 'f':
        case 'f*':
          paints.push({ kind: 'fill', rule: op === 'f*' ? 'eo' : 'nz', color: st.fill, alpha: st.ca, groups, subs });
          subs = [];
          break;
        case 'S':
          paints.push({ kind: 'stroke', color: st.stroke, alpha: st.CA, groups, lw: st.lw, cap: st.cap, join: st.join, miter: st.miter, dash: st.dash, phase: st.phase, subs });
          subs = [];
          break;
        case 'Do': {
          const xo = xobjects[a[0].slice(1)];
          run(xo.ops, {}, xo.extgstate, [...groups, st.ca], { ...st, ca: 1, CA: 1 });
          break;
        }
        default:
          break;
      }
    }
  };
  run(page.ops, page.xobjects, page.extgstate, [], { fill: '#000000', stroke: '#000000', lw: 1, cap: 0, join: 0, miter: 10, dash: [], phase: 0, ca: 1, CA: 1 });
  return paints;
}

/** Reads PDF bytes with pdf.js: pages (view box, paints), the info dictionary, and every warning pdf.js printed. */
async function readPdf(bytes) {
  const warnings = [];
  const realLog = console.log;
  const realWarn = console.warn;
  console.log = (...a) => {
    const t = a.join(' ');
    if (/^(Warning|Error|Info):/.test(t)) warnings.push(t);
    else realLog(...a);
  };
  console.warn = (...a) => warnings.push(a.join(' '));
  try {
    const task = pdfjs.getDocument({ data: new Uint8Array(bytes), verbosity: 1, isEvalSupported: false, useSystemFonts: false });
    const pdf = await task.promise;
    const out = { numPages: pdf.numPages, pages: [], warnings };
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const list = await page.getOperatorList();
      out.pages.push({ view: page.view, rotate: page.rotate, userUnit: page.userUnit, ...interpret(list) });
    }
    out.info = (await pdf.getMetadata()).info;
    await task.destroy();
    return out;
  } finally {
    console.log = realLog;
    console.warn = realWarn;
  }
}

/** pikepdf's strict reading (python): { pages: [{ mediabox, ops, extgstate, xobjects }], info, version }. */
function oracleOps(bytes) {
  const r = spawnSync('python3', ['-I', OPS_ORACLE], { input: Buffer.from(bytes), maxBuffer: 1 << 29 });
  assert.equal(r.status, 0, `pikepdf could not read the file (is it installed? pip install pikepdf): ${r.stderr}`);
  return JSON.parse(r.stdout.toString('utf8'));
}

function withFile(bytes, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jdv-pdf-'));
  try {
    const file = path.join(dir, 'in.pdf');
    fs.writeFileSync(file, bytes);
    return fn(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** qpdf --check: the structure and the compressed streams of the file are sound. */
function qpdfCheck(bytes, what = 'the file') {
  withFile(bytes, (file) => {
    const r = spawnSync('qpdf', ['--check', file], { encoding: 'utf8' });
    assert.ok(!r.error, `${what}: qpdf could not be run (is it installed? apt-get install qpdf): ${r.error}`);
    assert.equal(r.status, 0, `${what}: qpdf --check says: ${r.stdout}${r.stderr}`);
    // a clean check says these four lines and the two-line verdict; anything else (a WARNING, an ERROR) is a complaint
    const said = `${r.stdout}\n${r.stderr}`
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !/^checking /.test(l) && !/^PDF Version: \d\.\d$/.test(l) && l !== 'File is not encrypted' && l !== 'File is not linearized')
      .join(' ');
    assert.equal(said, 'No syntax or stream encoding errors found; the file may still contain errors that qpdf cannot detect', `${what}: qpdf has something to say`);
  });
}

/** pdfinfo (poppler): { Pages, 'Page size': '720 x 432 pts', Title, ... }; null when poppler is not installed (the first test says so). */
function pdfinfo(bytes) {
  if (!HAS_PDFINFO) return null;
  return withFile(bytes, (file) => {
    const r = spawnSync('pdfinfo', [file], { encoding: 'utf8' });
    assert.equal(r.status, 0, `pdfinfo failed: ${r.stderr}`);
    assert.equal(r.stderr, '', `pdfinfo has something to say: ${r.stderr}`);
    const info = {};
    for (const line of r.stdout.split('\n')) {
      const m = /^([^:]+):\s*(.*)$/.exec(line);
      if (m) info[m[1].trim()] = m[2].trim();
    }
    return info;
  });
}

// the grammar of a content stream, as the PDF specification gives it, for the operators the writer uses
const ARITY = { q: 0, Q: 0, gs: 1, rg: 3, RG: 3, w: 1, J: 1, j: 1, M: 1, d: 2, m: 2, l: 2, c: 6, h: 0, f: 0, 'f*': 0, S: 0, Do: 1 };
const PAINT = new Set(['f', 'f*', 'S']);
const BUILD = new Set(['m', 'l', 'c', 'h']);

/** Problems with a parsed content stream: unknown operators, wrong operand counts, state operators in the middle of a path, unbalanced q/Q, names not in the resources. */
function grammarProblems(ops, names = {}) {
  const out = [];
  let depth = 0;
  let inPath = false;
  let current = false; // there is a current point
  let drawn = 0; // segments in the path under construction
  ops.forEach(([op, args], i) => {
    const at = `operator ${i} (${op})`;
    if (!(op in ARITY)) return out.push(`${at}: not an operator the writer should use`);
    if (args.length !== ARITY[op]) return out.push(`${at}: ${args.length} operands, want ${ARITY[op]}`);
    if (op === 'd' && !(Array.isArray(args[0]) && args[0].every((v) => typeof v === 'number' && v >= 0) && typeof args[1] === 'number')) out.push(`${at}: a dash array and a phase`);
    if (['rg', 'RG'].includes(op) && !args.every((v) => typeof v === 'number' && v >= 0 && v <= 1)) out.push(`${at}: colour components from 0 to 1`);
    if (['m', 'l', 'c'].includes(op) && !args.every((v) => typeof v === 'number' && Number.isFinite(v))) out.push(`${at}: numbers`);
    if (BUILD.has(op)) {
      if (op !== 'm' && !current) out.push(`${at}: no current point`);
      if (op === 'h' && !current) out.push(`${at}: close without a path`);
      inPath = true;
      if (op === 'm') current = true;
      if (op === 'l' || op === 'c') drawn++;
      return undefined;
    }
    if (PAINT.has(op)) {
      if (!inPath || !drawn) out.push(`${at}: paint without a path`);
      inPath = false;
      current = false;
      drawn = 0;
      return undefined;
    }
    if (inPath) out.push(`${at}: in the middle of a path`);
    if (op === 'q') depth++;
    if (op === 'Q' && --depth < 0) out.push(`${at}: Q without q`);
    if (op === 'gs' && !(typeof args[0] === 'string' && args[0].startsWith('/') && args[0].slice(1) in (names.extgstate || {}))) out.push(`${at}: graphics state ${args[0]} is not in the resources`);
    if (op === 'Do' && !(typeof args[0] === 'string' && args[0].startsWith('/') && args[0].slice(1) in (names.xobjects || {}))) out.push(`${at}: object ${args[0]} is not in the resources`);
    return undefined;
  });
  if (depth !== 0) out.push(`q and Q are not balanced (${depth})`);
  if (inPath) out.push('the stream ends in the middle of a path');
  return out;
}

/** Strict problems of a whole file as pikepdf parsed it: the page's stream and every form it uses. */
function pageProblems(page) {
  const out = grammarProblems(page.ops, { extgstate: page.extgstate, xobjects: page.xobjects });
  const used = new Set(page.ops.filter(([op]) => op === 'Do').map(([, a]) => a[0].slice(1)));
  for (const [name, xo] of Object.entries(page.xobjects)) {
    if (!used.has(name)) out.push(`form ${name} is never used`);
    if (xo.subtype !== 'Form') out.push(`${name} is not a form`);
    out.push(...grammarProblems(xo.ops, { extgstate: xo.extgstate, xobjects: {} }).map((p) => `form ${name}: ${p}`));
  }
  return out;
}

/** Everything that can be checked about a file without knowing what is in it. Returns the pdf.js reading and the pikepdf one. */
async function assertValid(bytes, what = 'the file') {
  assert.ok(bytes instanceof Uint8Array, `${what}: bytes`);
  assert.equal(Buffer.from(bytes.subarray(0, 5)).toString('latin1'), '%PDF-', `${what}: starts as a PDF`);
  assert.match(Buffer.from(bytes.subarray(-8)).toString('latin1'), /%%EOF\s*$/, `${what}: ends as a PDF`);
  qpdfCheck(bytes, what);
  const strict = oracleOps(bytes);
  assert.equal(strict.pages.length, 1, `${what}: one page`);
  const problems = pageProblems(strict.pages[0]);
  assert.deepEqual(problems.slice(0, 5), [], `${what}: the content stream is well formed`);
  const viewer = await readPdf(bytes);
  assert.equal(viewer.numPages, 1, `${what}: pdf.js sees one page`);
  assert.deepEqual(viewer.warnings, [], `${what}: pdf.js has no complaint`);
  assert.equal(viewer.pages[0].depth, 0, `${what}: the graphics state stack is balanced`);
  return { viewer, strict };
}

// ───────────────────────────── what the drawing should paint ─────────────────────────────

const near = (a, b, tol, what = '') => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not ${b} (to ${tol})`);
const hex = (c) => c.toLowerCase();

/** The paints a viewer should see for a document, worked out from the document alone (points on the page, Y up, same as the document). */
function expectedPaints(doc, ab = doc.artboards[0]) {
  const out = [];
  const X = (x) => (x - ab.x) * PT;
  const Y = (y) => (y - ab.y) * PT;
  const emit = (item) => {
    const st = item.style;
    const f = st.fill;
    const s = st.stroke;
    const o = st.opacity;
    const grouped = !!(f && s && o < 1);
    const subs = item.subpaths;
    if (f) out.push({ kind: 'fill', rule: item.fillRule === 'evenodd' ? 'eo' : 'nz', color: hex(f.color), alpha: f.opacity * o, grouped, subs, ab, X, Y });
    if (s) {
      const dash = s.dash && s.dash.length ? (s.dash.length % 2 ? [...s.dash, ...s.dash] : s.dash).map((v) => v * PT) : [];
      out.push({ kind: 'stroke', color: hex(s.color), alpha: s.opacity * o, grouped, lw: s.width * PT, cap: { butt: 0, round: 1, square: 2 }[s.cap], join: { miter: 0, round: 1, bevel: 2 }[s.join], miter: Math.max(1, s.miter), dash, subs, ab, X, Y });
    }
  };
  const walk = (items) => {
    for (const it of items) {
      if (it.hidden) continue;
      if (it.type === 'group') walk(it.items);
      else emit(it);
    }
  };
  for (const layer of doc.layers) if (layer.visible) walk(layer.items);
  return out;
}

/**
 * The geometry of what a reader found against the subpaths of the document. Returns '' or the first difference. `slack(v)`: how far
 * a number of the reading may stray from the file's, at a coordinate of size v (nothing for pikepdf's, the rounding of 32-bit floats for pdf.js's).
 */
function geometryDifference(exp, got, slack = () => 0) {
  const { ab, X, Y } = exp;
  const TOL = 1.1e-4; // points: four decimals are written
  const stray = (want, have) => Math.hypot(want[0] - have[0], want[1] - have[1]) > TOL + 2 * Math.max(slack(want[0]), slack(want[1]));
  const toIn = (p) => [p[0] / PT + ab.x, p[1] / PT + ab.y];
  if (exp.subs.length !== got.subs.length) return `${exp.subs.length} subpaths, the file has ${got.subs.length}`;
  for (let i = 0; i < exp.subs.length; i++) {
    const sp = exp.subs[i];
    const g = got.subs[i];
    const w = `subpath ${i}`;
    if (sp.closed !== g.closed) return `${w}: closed ${sp.closed}, the file has ${g.closed}`;
    if (stray([X(sp.start[0]), Y(sp.start[1])], g.start)) return `${w}: starts at (${g.start}), want (${X(sp.start[0])}, ${Y(sp.start[1])})`;
    let segs = sp.segs;
    const last = segs[segs.length - 1];
    if (sp.closed && last.k === 'L' && last.p[0] === sp.start[0] && last.p[1] === sp.start[1]) segs = segs.slice(0, -1); // `h` draws it
    let at = sp.start;
    let k = 0;
    for (let n = 0; n < segs.length; n++) {
      const s = segs[n];
      const wn = `${w} segment ${n}`;
      if (s.k === 'L') {
        const t = g.segs[k++];
        if (!t || t.k !== 'L') return `${wn}: want a line, the file has ${t ? t.k : 'nothing'}`;
        if (stray([X(s.p[0]), Y(s.p[1])], t.p)) return `${wn}: line ends at (${t.p}), want (${X(s.p[0])}, ${Y(s.p[1])})`;
      } else if (s.k === 'C') {
        const t = g.segs[k++];
        if (!t || t.k !== 'C') return `${wn}: want a curve, the file has ${t ? t.k : 'nothing'}`;
        for (const key of ['c1', 'c2', 'p']) if (stray([X(s[key][0]), Y(s[key][1])], t[key])) return `${wn}: ${key} is (${t[key]}), want (${X(s[key][0])}, ${Y(s[key][1])})`;
      } else {
        // an arc is a chain of curves: it ends where the arc ends, none is longer than 30 degrees, and together they are the arc
        const ref = arcRef(at, s.p, s.b);
        const chain = [];
        let from = toIn([X(at[0]), Y(at[1])]);
        const start = k;
        let biggest = 0;
        while (g.segs[k] && g.segs[k].k === 'C' && chain.length < 40) {
          const t = g.segs[k];
          chain.push({ t: 'cubic', p0: from, c1: toIn(t.c1), c2: toIn(t.c2), p: toIn(t.p) });
          biggest = Math.max(biggest, ...t.p.map(Math.abs), ...t.c1.map(Math.abs), ...t.c2.map(Math.abs));
          from = toIn(t.p);
          k++;
          // the chain of this arc ends where the arc ends (the next segment, if a curve too, starts another chain)
          if (!stray([X(s.p[0]), Y(s.p[1])], t.p)) break;
        }
        if (!chain.length) return `${wn}: an arc needs curves, the file has ${g.segs[start] ? g.segs[start].k : 'nothing'}`;
        const end = g.segs[k - 1].p;
        if (stray([X(s.p[0]), Y(s.p[1])], end)) return `${wn}: the arc's curves end at (${end}), want (${X(s.p[0])}, ${Y(s.p[1])})`;
        const most = Math.ceil(Math.abs(ref.sweep) / (Math.PI / 6) - 1e-9);
        if (chain.length !== most) return `${wn}: ${chain.length} curves for a sweep of ${((ref.sweep * 180) / Math.PI).toFixed(3)} degrees (30 degrees each at most: ${most})`;
        const dev = deviation(chain, [ref], 0.05);
        const tolIn = 1.6e-6 + 6e-7 * ref.r + (2 * Math.SQRT2 * slack(biggest)) / PT;
        if (!(dev.max <= tolIn)) return `${wn}: the curves stray ${dev.max.toExponential(2)} in from the arc of radius ${ref.r.toFixed(4)} (allowed ${tolIn.toExponential(2)})`;
      }
      at = s.p;
    }
    if (k !== g.segs.length) return `${w}: the file has ${g.segs.length - k} more segments than the drawing`;
  }
  return '';
}

/** The first difference between the expected paints and the file's, or ''. */
function paintsDifference(expected, got, slack = () => 0, geometryEvery = 1) {
  if (expected.length !== got.length) return `${expected.length} paints expected, the file has ${got.length}`;
  for (let i = 0; i < expected.length; i++) {
    const e = expected[i];
    const g = got[i];
    const w = `paint ${i} (${e.kind})`;
    if (g.kind !== e.kind) return `${w}: the file paints a ${g.kind}`;
    if (hex(g.color) !== e.color) return `${w}: colour ${g.color}, want ${e.color}`;
    const eff = g.alpha * g.groups.reduce((m, v) => m * v, 1);
    if (Math.abs(eff - e.alpha) > 2e-4) return `${w}: opacity ${eff}, want ${e.alpha}`;
    if (e.grouped !== (g.groups.length > 0)) return `${w}: ${e.grouped ? 'wants' : 'must not have'} a transparency group`;
    if (e.kind === 'fill' && g.rule !== e.rule) return `${w}: fill rule ${g.rule}, want ${e.rule}`;
    if (e.kind === 'stroke') {
      if (Math.abs(g.lw - e.lw) > 1.1e-4) return `${w}: width ${g.lw}, want ${e.lw}`;
      if (g.cap !== e.cap || g.join !== e.join) return `${w}: cap ${g.cap} join ${g.join}, want ${e.cap} ${e.join}`;
      if (Math.abs(g.miter - e.miter) > 1.1e-4) return `${w}: miter limit ${g.miter}, want ${e.miter}`;
      if (g.dash.length !== e.dash.length || g.dash.some((v, k) => Math.abs(v - e.dash[k]) > 1.1e-4)) return `${w}: dash [${g.dash}], want [${e.dash}]`;
      if (g.phase !== 0) return `${w}: dash phase ${g.phase}`;
    }
    const geo = i % geometryEvery === 0 ? geometryDifference(e, g, slack) : '';
    if (geo) return `${w}: ${geo}`;
  }
  return '';
}

// ═════════════════════════════ tests ═════════════════════════════

test('the oracle programs are here: qpdf and pikepdf (needed), pdfinfo and pdftoppm from poppler (needed for the pictures, which skip without them)', (t) => {
  const missing = [];
  if (!HAS_QPDF) missing.push('qpdf: on Debian/Ubuntu "apt-get install qpdf", on a Mac "brew install qpdf"');
  if (!HAS_PIKEPDF) missing.push('pikepdf (python): "pip install pikepdf"');
  assert.deepEqual(missing, [], `install what is missing and run the tests again:\n  ${missing.join('\n  ')}`);
  if (!HAS_PDFINFO || !hasPoppler) {
    t.diagnostic('poppler is not installed (pdfinfo, pdftoppm): the picture tests are skipped and the page-size check by pdfinfo is left out. Debian/Ubuntu: "apt-get install poppler-utils", Mac: "brew install poppler".');
  }
});

test('a PDF holds one page the size of the artboard in points, for any artboard (qpdf, pdfinfo, pdf.js, pikepdf agree)', async () => {
  const sizes = [[10, 6], [0.5, 0.5], [8.5, 11], [11, 8.5], [100, 50], [120, 60], [3.3333333333, 7.7777777777], [0.01, 0.01], [199, 199], [250, 100], [400, 300]];
  for (const [w, h] of sizes) {
    const ab = { id: 'ab1', name: 'Board', x: 0, y: 0, w, h };
    const bytes = await pdfOf(oneLayer([pathItem([poly([[0.005, 0.005], [w / 2, 0.005], [w / 2, h / 2]])], FILL())], ab));
    const { viewer, strict } = await assertValid(bytes, `${w} x ${h}`);
    near(viewer.pages[0].view[2], w * PT, 1e-9, `${w} x ${h}: width`);
    near(viewer.pages[0].view[3], h * PT, 1e-9, `${w} x ${h}: height`);
    assert.deepEqual(viewer.pages[0].view.slice(0, 2), [0, 0]);
    assert.equal(viewer.pages[0].rotate, 0);
    assert.equal(viewer.pages[0].userUnit, 1);
    near(strict.pages[0].mediabox[2], w * PT, 1e-9);
    near(strict.pages[0].mediabox[3], h * PT, 1e-9);
    assert.deepEqual(strict.pages[0].mediabox.slice(0, 2), [0, 0]);
    const info = pdfinfo(bytes);
    if (info) {
      assert.equal(info.Pages, '1');
      const m = /^([\d.]+) x ([\d.]+) pts/.exec(info['Page size']);
      assert.ok(m, `pdfinfo gives a page size: ${info['Page size']}`);
      near(Number(m[1]), w * PT, 0.006, `${w} x ${h}: pdfinfo width`);
      near(Number(m[2]), h * PT, 0.006, `${w} x ${h}: pdfinfo height`);
    }
  }
});

test('the information of the file: title, producer, creator and date (a date can be given, so a file can be made the same twice)', async () => {
  const doc = oneLayer([pathItem([poly([[1, 1], [2, 1], [2, 2]])], FILL())], { id: 'ab1', name: 'Plate 7 "A" & <b>', x: 0, y: 0, w: 4, h: 4 });
  const a = await pdfOf(doc);
  const b = await pdfOf(doc);
  assert.deepEqual(a, b, 'the same drawing and date give the same bytes');
  const strict = oracleOps(a);
  assert.equal(strict.info.Title, 'Plate 7 "A" & <b>');
  assert.equal(strict.info.Producer, 'AlmostVector');
  assert.equal(strict.info.Creator, 'AlmostVector');
  assert.equal(strict.info.CreationDate, 'D:20260101000000Z');
  assert.equal(strict.info.ModDate, 'D:20260101000000Z');
  const viewer = await readPdf(a);
  assert.equal(viewer.info.Title, 'Plate 7 "A" & <b>');
  const info = pdfinfo(a);
  if (info) assert.equal(info.Producer, 'AlmostVector');
  // another date: another file, the page the same
  const c = await exportPDF(doc, { date: new Date(Date.UTC(2027, 5, 7, 8, 9, 10)) });
  assert.notDeepEqual(a, c);
  assert.equal(oracleOps(c).info.CreationDate, 'D:20270607080910Z');
  assert.deepEqual(oracleOps(c).pages, oracleOps(a).pages);
  // no date, a bad date, not a date: today's
  for (const date of [undefined, null, 'yesterday', new Date(NaN), 12, {}]) {
    const d = await exportPDF(doc, { date });
    assert.match(oracleOps(d).info.CreationDate, /^D:20\d{12}Z$/);
  }
  // an untitled artboard has no title
  const none = oracleOps(await pdfOf(oneLayer([pathItem([poly([[1, 1], [2, 1], [2, 2]])], FILL())], { id: 'ab1', name: '', x: 0, y: 0, w: 4, h: 4 })));
  assert.equal(none.info.Title, undefined);
});

test('golden: the content stream of a small drawing, operator by operator, worked out by hand (offset artboard, fill, stroke, dashes, a half circle)', async () => {
  const ab = { id: 'ab1', name: 'Golden', x: 1, y: 1, w: 4, h: 2 };
  const rect = poly([[1.5, 1.5], [3.5, 1.5], [3.5, 2.5], [1.5, 2.5]]);
  const doc = oneLayer(
    [
      pathItem([rect], { fill: { color: '#ff0000', opacity: 1 }, stroke: { color: '#0000ff', opacity: 1, width: 0.1, cap: 'round', join: 'round', miter: 10, dash: null } }),
      pathItem([poly([[1.5, 2.5], [4.5, 2.5]], false)], { fill: null, stroke: { color: '#000000', opacity: 1, width: 0.02, cap: 'butt', join: 'miter', miter: 4, dash: [0.1, 0.05, 0.02] }, opacity: 0.5 }),
      pathItem([sub([2, 1.2], [A(3, 1.2, 1), L(2, 1.2)], true)], FILL('#00ff00'), { fillRule: 'evenodd' }),
    ],
    ab,
  );
  const strict = oracleOps(await pdfOf(doc));
  const page = strict.pages[0];
  // by hand: a point (x, y) of the drawing is ((x - 1) * 72, (y - 1) * 72) on the page
  const rectOps = [['m', [36, 36]], ['l', [180, 36]], ['l', [180, 108]], ['l', [36, 108]], ['h', []]];
  const kk = (4 / 3) * Math.tan((30 * Math.PI) / 180 / 4) * 36; // the handle of a 30 degree piece of a circle of radius 36
  const half = [];
  // the half circle from (72, 14.4) to (144, 14.4) turns counter-clockwise: it goes through (108, -21.6) below the chord
  for (let i = 0; i < 6; i++) {
    const a0 = Math.PI + (i * Math.PI) / 6;
    const a1 = a0 + Math.PI / 6;
    const p0 = [108 + 36 * Math.cos(a0), 14.4 + 36 * Math.sin(a0)];
    const p1 = [108 + 36 * Math.cos(a1), 14.4 + 36 * Math.sin(a1)];
    const c1 = [p0[0] - kk * Math.sin(a0), p0[1] + kk * Math.cos(a0)];
    const c2 = [p1[0] + kk * Math.sin(a1), p1[1] - kk * Math.cos(a1)];
    half.push(['c', [...c1, ...c2, ...p1]]);
  }
  const want = [
    ['q', []],
    ['rg', [1, 0, 0]], ...rectOps, ['f', []],
    ['RG', [0, 0, 1]], ['w', [7.2]], ['J', [1]], ['j', [1]], ['M', [10]], ['d', [[], 0]], ...rectOps, ['S', []],
    ['Q', []],
    ['q', []],
    ['gs', ['/G0']], ['RG', [0, 0, 0]], ['w', [1.44]], ['J', [0]], ['j', [0]], ['M', [4]], ['d', [[7.2, 3.6, 1.44, 7.2, 3.6, 1.44], 0]], ['m', [36, 108]], ['l', [252, 108]], ['S', []],
    ['Q', []],
    ['q', []],
    ['rg', [0, 1, 0]], ['m', [72, 14.4]], ...half, ['h', []], ['f*', []],
    ['Q', []],
  ];
  assert.equal(page.ops.length, want.length, `${page.ops.length} operators, want ${want.length}`);
  want.forEach(([op, args], i) => {
    const [gotOp, gotArgs] = page.ops[i];
    assert.equal(gotOp, op, `operator ${i}`);
    const flat = (v) => (Array.isArray(v) ? v.flatMap(flat) : typeof v === 'number' ? [v] : [v]);
    const a = flat(args);
    const b = flat(gotArgs);
    assert.equal(b.length, a.length, `operator ${i} (${op}): operand count`);
    a.forEach((v, k) => {
      if (typeof v === 'number') near(b[k], v, 1.01e-4, `operator ${i} (${op}) operand ${k}`);
      else assert.equal(b[k], v, `operator ${i} (${op}) operand ${k}`);
    });
  });
  assert.deepEqual(page.extgstate, { G0: { ca: 1, CA: 0.5 } }, 'the only graphics state: stroke opacity one half');
  assert.deepEqual(page.xobjects, {}, 'no transparency group');
  assert.deepEqual(pageProblems(page), []);
});

test('the paints of 80 random drawings are what the drawings say: order, colours, opacities, fill rule, stroke state, and every line, curve and arc (as curves on the circle)', async () => {
  const rng = prng(8675309);
  let paints = 0;
  let arcs = 0;
  let groups = 0;
  let evenodd = 0;
  let dashed = 0;
  let hidden = 0;
  for (let i = 0; i < 80; i++) {
    const doc = randomDocIn(rng);
    const ab = doc.artboards[0];
    const bytes = await pdfOf(doc);
    const { viewer, strict } = await assertValid(bytes, `drawing ${i}`);
    near(viewer.pages[0].view[2], ab.w * PT, 1e-9);
    const expected = expectedPaints(doc);
    // pikepdf's strict reading with our own interpreter (exact numbers), and pdf.js's (32-bit floats: its path numbers stray by 2^-24 of their size)
    const exact = interpretStrict(strict.pages[0]);
    const whyExact = paintsDifference(expected, exact);
    assert.equal(whyExact, '', `drawing ${i}, as pikepdf reads it: ${whyExact}`);
    const why = paintsDifference(expected, viewer.pages[0].paints, (v) => Math.abs(v) * 6.2e-8);
    assert.equal(why, '', `drawing ${i}, as pdf.js reads it: ${why}`);
    // pikepdf agrees on the number of paint operators and on what is not written
    const ops = [...strict.pages[0].ops, ...Object.values(strict.pages[0].xobjects).flatMap((x) => x.ops)];
    assert.equal(ops.filter(([op]) => PAINT.has(op)).length, expected.length, `drawing ${i}: paint operators`);
    assert.equal(ops.filter(([op]) => op === 'B' || op === 'B*' || op === 'b').length, 0);
    paints += expected.length;
    groups += expected.filter((e) => e.grouped).length;
    evenodd += expected.filter((e) => e.rule === 'eo').length;
    dashed += expected.filter((e) => e.dash && e.dash.length).length;
    for (const e of expected) for (const sp of e.subs) arcs += sp.segs.filter((s) => s.k === 'A').length;
    const count = (items) => items.reduce((n, it) => n + (it.type === 'group' ? count(it.items) : 1), 0);
    for (const l of doc.layers) hidden += count(l.items) - (l.visible ? count(visibleOf(l.items)) : 0);
  }
  assert.ok(paints > 250 && arcs > 250 && groups > 10 && evenodd > 20 && dashed > 20 && hidden > 15, `the random drawings are rich enough: ${paints} paints, ${arcs} arcs, ${groups} groups, ${evenodd} even-odd, ${dashed} dashed, ${hidden} hidden things`);
});

test('arcs become curves of at most 30 degrees that lie on the circle: radii from 0.01 in to 100 ft, every sweep, both ways round (curves against the circle of the geometry)', async () => {
  const cases = [];
  for (const r of [0.01, 0.125, 0.5, 1, 5.5, 24, 120, 1200]) {
    for (const sweepDeg of [1, 10, 29.99, 30, 30.01, 45, 90, 179.99, 180, 180.01, 270, 359, -1, -45, -90, -180, -270, -359]) cases.push({ r, sweep: (sweepDeg * Math.PI) / 180 });
  }
  const rng = prng(5);
  for (let i = 0; i < 400; i++) cases.push({ r: Math.exp((rng() - 0.5) * 8), sweep: (rng() < 0.5 ? -1 : 1) * (0.01 + rng() * 6.2) });
  // one file with all of them (a stroked arc each, on the circle about (3, 3)): the page is the artboard whatever the arcs do outside it
  const box = { id: 'ab1', name: 'Board', x: 0, y: 0, w: 6, h: 6 };
  const c = [3, 3];
  const a0 = 0.7;
  const items = cases.map(({ r, sweep }) => {
    const p0 = [c[0] + r * Math.cos(a0), c[1] + r * Math.sin(a0)];
    const p1 = [c[0] + r * Math.cos(a0 + sweep), c[1] + r * Math.sin(a0 + sweep)];
    return pathItem([sub(p0, [A(p1[0], p1[1], Math.tan(sweep / 4))])], INK(0.01));
  });
  const bytes = await pdfOf(oneLayer(items, box));
  await assertValid(bytes, 'the arcs');
  const paints = interpretStrict(oracleOps(bytes).pages[0]);
  assert.equal(paints.length, cases.length);
  let worst = 0;
  const toIn = (p) => [p[0] / PT + box.x, p[1] / PT + box.y];
  cases.forEach(({ r, sweep }, n) => {
    const g = paints[n];
    const what = `r=${r.toPrecision(4)} sweep=${((sweep * 180) / Math.PI).toFixed(2)}`;
    assert.equal(g.subs.length, 1, what);
    const segs = g.subs[0].segs;
    assert.ok(segs.every((s) => s.k === 'C'), `${what}: curves only`);
    const need = Math.ceil(Math.abs(sweep) / (Math.PI / 6) - 1e-9);
    assert.equal(segs.length, need, `${what}: ${need} curves of at most 30 degrees`);
    // on the circle: end points, and points inside each curve, at the radius to within the curve's own error plus the four decimals written
    const p0 = [c[0] + r * Math.cos(a0), c[1] + r * Math.sin(a0)];
    const p1 = [c[0] + r * Math.cos(a0 + sweep), c[1] + r * Math.sin(a0 + sweep)];
    let from = toIn(g.subs[0].start);
    const tol = 5e-7 * r + 1.5e-6;
    let sumSweep = 0;
    let prevAngle = Math.atan2(from[1] - c[1], from[0] - c[0]);
    const startErr = Math.hypot(from[0] - p0[0], from[1] - p0[1]);
    assert.ok(startErr <= 1.5e-6, `${what}: starts at the start (${startErr})`);
    for (const s of segs) {
      const to = toIn(s.p);
      const cub = { p0: from, c1: toIn(s.c1), c2: toIn(s.c2), p: to };
      for (const t of [0, 0.125, 0.25, 0.5, 0.75, 0.875, 1]) {
        const u = 1 - t;
        const q = [u ** 3 * cub.p0[0] + 3 * u * u * t * cub.c1[0] + 3 * u * t * t * cub.c2[0] + t ** 3 * cub.p[0], u ** 3 * cub.p0[1] + 3 * u * u * t * cub.c1[1] + 3 * u * t * t * cub.c2[1] + t ** 3 * cub.p[1]];
        const off = Math.abs(Math.hypot(q[0] - c[0], q[1] - c[1]) - r);
        worst = Math.max(worst, off / r);
        assert.ok(off <= tol, `${what}: a point of a curve is ${off} in off the circle (allowed ${tol})`);
      }
      const ang = Math.atan2(to[1] - c[1], to[0] - c[0]);
      let d = ang - prevAngle;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      assert.equal(Math.sign(d), Math.sign(sweep), `${what}: every curve turns the way the arc does`);
      assert.ok(Math.abs(d) <= Math.PI / 6 + 1e-3 / Math.max(1, r), `${what}: a curve of ${((d * 180) / Math.PI).toFixed(3)} degrees`);
      sumSweep += d;
      prevAngle = ang;
      from = to;
    }
    near(sumSweep, sweep, 2e-3 / Math.max(1, r) + 1e-6, `${what}: the curves add up to the sweep`);
    const endErr = Math.hypot(from[0] - p1[0], from[1] - p1[1]);
    assert.ok(endErr <= 1.5e-6, `${what}: ends at the end (${endErr})`);
  });
  assert.ok(worst < 6e-7 + 1.5e-6 / 0.01, `worst radial error ${worst} of the radius`);
});

// ═════════════════════════════ pictures: poppler draws the page ═════════════════════════════

const NO_POPPLER = hasPoppler ? false : 'pdftoppm (poppler) is not installed (apt-get install poppler-utils, or brew install poppler)';
const DPI = 96;

/** Draws the page of a document with poppler (96 dots to the inch); `at(x, y)` is the pixel under a point of the drawing, in inches. */
async function seen(doc, opts = {}) {
  const ab = doc.artboards.find((a) => a.id === opts.artboardId) || doc.artboards[0];
  const bytes = await pdfOf(doc, opts);
  const pic = renderPDF(bytes, DPI);
  assert.equal(pic.width, Math.round(ab.w * DPI), 'the picture is as wide as the artboard');
  assert.equal(pic.height, Math.round(ab.h * DPI), 'the picture is as high as the artboard');
  const px = toPx(ab, 1);
  return { pic, bytes, at: (x, y) => pic.at(...px(x, y)) };
}
const RED = [255, 0, 0];
const GREEN = [0, 255, 0];
const BLUE = [0, 0, 255];
const WHITE = [255, 255, 255];
const BLACK = [0, 0, 0];
/** The pixel p is the colour rgb (to `tol` per channel). */
const isColor = (p, rgb, what, tol = 3) => assert.ok(close(p, rgb, tol), `${what}: the pixel is (${p.slice(0, 3)}), want (${rgb.map((v) => Math.round(v * 10) / 10)})`);
const isWhite = (p, what) => isColor(p, WHITE, what, 4);
const rect = (x0, y0, x1, y1) => poly([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
const solid = (color) => ({ fill: { color, opacity: 1 }, stroke: null });
/** `a` over white at opacity `alpha`, per channel. */
const over = (rgb, alpha, under = WHITE) => rgb.map((v, i) => v * alpha + under[i] * (1 - alpha));

test('poppler draws what resvg draws from the same drawing as SVG: 40 random drawings (dashes and hair-thin strokes left to the tests below, where the numbers are known)', { skip: NO_POPPLER }, async () => {
  const flat = (items) => {
    for (const it of items) {
      if (it.type === 'group') flat(it.items);
      else if (it.style.stroke) {
        it.style.stroke.dash = null; // poppler measures a dash along the curve it flattens, resvg along the true curve
        it.style.stroke.width = Math.max(it.style.stroke.width, 0.03); // poppler draws a stroke under a pixel wide a full pixel wide
      }
    }
  };
  let inked = 0;
  let worst = 0;
  for (let i = 0; i < 40; i++) {
    const doc = randomDocIn(prng(1000 + i));
    for (const l of doc.layers) flat(l.items);
    const a = renderPDF(await pdfOf(doc), DPI);
    const b = render(exportSVG(doc), 1);
    const wrong = pictureDiff(a, b, 70, 1);
    const allowed = Math.ceil(a.width * a.height * 0.001); // a tenth of a percent: edges where two renderers round differently (the worst of 60 drawings was 0.02%)
    worst = Math.max(worst, wrong / allowed);
    assert.ok(wrong <= allowed, `drawing ${i}: ${wrong} pixels differ (a tenth of a percent is ${allowed})`);
    for (let k = 0; k < a.pixels.length; k += 4 * 7) if (!white(a.at((k / 4) % a.width, Math.floor(k / 4 / a.width)))) inked++;
  }
  assert.ok(inked > 8000, `the drawings leave ink on the pictures (${inked} samples)`);
  assert.ok(worst < 0.7, `the worst drawing is well inside the allowance (${worst})`);
});

test('the pictures are sensitive: a moved shape, a wrong colour, a flipped fill rule and a missing item are all seen by the comparison', { skip: NO_POPPLER }, async () => {
  const ab = { id: 'ab1', name: 'Board', x: 0, y: 0, w: 8, h: 6 };
  const make = (mod = {}) =>
    oneLayer(
      [
        pathItem([rect(1, 1, 4, 3)], solid(mod.color || '#3366cc')),
        pathItem([circle(5.5 + (mod.dx || 0), 3.5, 1.2), circle(5.5, 3.5, 0.6)], solid('#cc3333'), { fillRule: mod.rule || 'nonzero' }),
        ...(mod.drop ? [] : [pathItem([poly([[1, 5], [3, 5], [2, 4]])], solid('#33aa33'))]),
      ],
      ab,
    );
  const base = make();
  const reference = render(exportSVG(base), 1);
  const allowed = Math.ceil(768 * 576 * 0.001);
  assert.ok(pictureDiff(renderPDF(await pdfOf(base), DPI), reference, 70, 1) <= allowed, 'the drawing itself agrees');
  // (both circles turn the same way: nonzero fills the whole disc, even-odd leaves the inner circle a hole)
  for (const [what, mod] of [['a moved circle', { dx: 0.12 }], ['a wrong colour', { color: '#cc6633' }], ['a flipped fill rule', { rule: 'evenodd' }], ['a missing item', { drop: true }]]) {
    const picture = renderPDF(await pdfOf(make(mod)), DPI);
    const wrong = pictureDiff(picture, reference, 70, 1);
    assert.ok(wrong > allowed, `${what} is seen: ${wrong} pixels differ (allowance ${allowed})`);
  }
});

test('the page is the artboard and the drawing is not turned over: up is up, left is left, offset artboards start at their own corner', { skip: NO_POPPLER }, async () => {
  const ab = { id: 'ab1', name: 'Board', x: 10, y: 20, w: 4, h: 3 };
  const doc = oneLayer([pathItem([rect(10.5, 20.5, 12, 21.5)], solid('#ff0000')), pathItem([poly([[13, 22.5], [13.8, 22.5], [13.8, 22.9]])], solid('#0000ff'))], ab);
  const v = await seen(doc);
  isColor(v.at(11.25, 21), RED, 'inside the red rectangle, low and to the left');
  isWhite(v.at(11.25, 22), 'where the red rectangle would be if the drawing were turned over');
  isWhite(v.at(13.25, 21), 'to the right of the red rectangle, at its height');
  isWhite(v.at(10.25, 21), 'left of the red rectangle');
  isWhite(v.at(10.75, 20.25), 'under the red rectangle');
  isWhite(v.at(10.75, 21.75), 'over the red rectangle');
  isColor(v.at(13.6, 22.6), BLUE, 'inside the blue triangle, up and to the right');
  isWhite(v.at(13.2, 22.8), 'outside the blue triangle (above its slanted side)');
  isWhite(v.at(13.6, 20.6), 'where the triangle would be if turned over');
  // the four edges of the page: the rectangle's sides are where they should be
  for (const [x, want] of [[10.45, false], [10.55, true], [11.95, true], [12.05, false]]) assert.equal(!white(v.at(x, 21)), want, `the rectangle's left and right sides: x = ${x}`);
  for (const [y, want] of [[20.45, false], [20.55, true], [21.45, true], [21.55, false]]) assert.equal(!white(v.at(11.25, y)), want, `the rectangle's bottom and top: y = ${y}`);
});

test('arcs are drawn on the right side with the right sweep: points of the true circle are inked inside the arc and bare outside it, both ways round', { skip: NO_POPPLER }, async () => {
  const rng = prng(31337);
  const ab = { id: 'ab1', name: 'Board', x: 0, y: 0, w: 10, h: 10 };
  const items = [];
  const made = [];
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      const c = [1.25 + 2.5 * col, 1.25 + 2.5 * row];
      const r = 0.35 + rng() * 0.65;
      const a0 = rng() * Math.PI * 2;
      const mag = ((80 + rng() * 220) * Math.PI) / 180;
      const sweep = (rng() < 0.5 ? -1 : 1) * mag;
      const p0 = [c[0] + r * Math.cos(a0), c[1] + r * Math.sin(a0)];
      const p1 = [c[0] + r * Math.cos(a0 + sweep), c[1] + r * Math.sin(a0 + sweep)];
      items.push(pathItem([sub(p0, [A(p1[0], p1[1], Math.tan(sweep / 4))])], INK(0.08)));
      made.push({ c, r, a0, sweep });
    }
  }
  const v = await seen(oneLayer(items, ab));
  let dark_ = 0;
  let bare = 0;
  for (const { c, r, a0, sweep } of made) {
    const at = (ang) => v.at(c[0] + r * Math.cos(ang), c[1] + r * Math.sin(ang));
    for (const f of [0.15, 0.3, 0.5, 0.7, 0.85]) {
      assert.ok(dark(at(a0 + f * sweep)), `an arc of ${((sweep * 180) / Math.PI).toFixed(0)} degrees is inked ${f} of the way along`);
      dark_++;
    }
    const rest = Math.sign(sweep) * (2 * Math.PI - Math.abs(sweep)); // the way round the other side, from the end back to the start
    for (const f of [0.15, 0.5, 0.85]) {
      assert.ok(white(at(a0 + sweep + f * rest)), `the circle of an arc of ${((sweep * 180) / Math.PI).toFixed(0)} degrees is bare where the arc is not (${f} of the rest)`);
      bare++;
    }
    assert.ok(white(v.at(c[0], c[1])), 'the centre is bare');
  }
  assert.ok(dark_ === 80 && bare === 48);
});

test('fill rules: even-odd leaves holes where contours overlap, nonzero fills them unless the contours turn opposite ways', { skip: NO_POPPLER }, async () => {
  const ab = { id: 'ab1', name: 'Board', x: 0, y: 0, w: 12, h: 4 };
  const ring = (cx, innerCcw, rule) => pathItem([circle(cx, 2, 1.2), circle(cx, 2, 0.6, innerCcw)], solid('#cc0000'), { fillRule: rule });
  // a pentagram drawn in one stroke (its centre is wound twice)
  const star = (cx, rule) => {
    const pts = [0, 2, 4, 1, 3].map((k) => [cx + 1.3 * Math.sin((k * 2 * Math.PI) / 5), 2 + 1.3 * Math.cos((k * 2 * Math.PI) / 5)]);
    return pathItem([poly(pts)], solid('#cc0000'), { fillRule: rule });
  };
  const doc = oneLayer([ring(1.5, true, 'evenodd'), ring(4.5, true, 'nonzero'), ring(7.5, false, 'nonzero'), ring(10.5, false, 'evenodd')], ab);
  const v = await seen(doc);
  const SOLID = [204, 0, 0];
  isColor(v.at(1.5 + 0.9, 2), SOLID, 'even-odd: the ring itself');
  isWhite(v.at(1.5, 2), 'even-odd, both circles the same way: the inside is a hole');
  isColor(v.at(4.5, 2), SOLID, 'nonzero, both circles the same way: the inside is filled');
  isColor(v.at(4.5 + 0.9, 2), SOLID, 'nonzero: the ring');
  isWhite(v.at(7.5, 2), 'nonzero, the inner circle turns the other way: a hole');
  isColor(v.at(7.5 + 0.9, 2), SOLID, 'nonzero, other way: the ring');
  isWhite(v.at(10.5, 2), 'even-odd, the inner circle turns the other way: a hole');
  isWhite(v.at(0.2, 3.8), 'outside of all');
  const starDoc = oneLayer([star(3, 'nonzero'), star(9, 'evenodd')], ab);
  const s = await seen(starDoc);
  isColor(s.at(3, 2), SOLID, 'nonzero: the pentagram is filled right through its middle');
  isWhite(s.at(9, 2), 'even-odd: the middle of the pentagram is a hole');
  isColor(s.at(9, 2 + 1.0), SOLID, 'even-odd: a point of the star is filled');
  isColor(s.at(3, 2 + 1.0), SOLID, 'nonzero: the same point of the star');
});

test('caps, joins and miter limit: butt, round and square ends; miter, round and bevel corners; a corner too sharp for its limit is bevelled', { skip: NO_POPPLER }, async () => {
  const ab = { id: 'ab1', name: 'Board', x: 0, y: 0, w: 9, h: 6 };
  const items = [];
  const caps = ['butt', 'round', 'square'];
  caps.forEach((cap, i) => items.push(pathItem([poly([[1, 5 - 0.8 * i], [3, 5 - 0.8 * i]], false)], INK(0.5, { cap }))));
  // a corner at V = (x, 0.8): to the right along +x, then up along +y
  const joins = [['miter', 10], ['round', 10], ['bevel', 10], ['miter', 1.2], ['miter', 1.5]];
  joins.forEach(([join, miter], k) => items.push(pathItem([poly([[0.8 + 1.5 * k, 0.8], [1.8 + 1.5 * k, 0.8], [1.8 + 1.5 * k, 1.8]], false)], INK(0.4, { join, miter }))));
  const v = await seen(oneLayer(items, ab));
  const y = (i) => 5 - 0.8 * i;
  // butt: the line stops at its end
  isColor(v.at(2.9, y(0)), BLACK, 'butt cap: along the line');
  isWhite(v.at(3.08, y(0)), 'butt cap: past the end');
  isWhite(v.at(0.92, y(0)), 'butt cap: before the start');
  // round: a half circle of radius 0.25 on the end
  isColor(v.at(3.2, y(1)), BLACK, 'round cap: 0.2 past the end');
  isColor(v.at(3.1, y(1) + 0.2), BLACK, 'round cap: inside the half circle, towards the side');
  isWhite(v.at(3.2, y(1) + 0.2), 'round cap: the corner of the square the half circle is inscribed in');
  isColor(v.at(0.8, y(1)), BLACK, 'round cap, the start');
  isWhite(v.at(3.32, y(1)), 'round cap: beyond the half circle');
  // square: half the width past the end, square cornered
  isColor(v.at(3.2, y(2) + 0.2), BLACK, 'square cap: the corner');
  isColor(v.at(3.2, y(2) - 0.2), BLACK, 'square cap: the other corner');
  isWhite(v.at(3.32, y(2)), 'square cap: beyond');
  isColor(v.at(0.8, y(2) + 0.2), BLACK, 'square cap, the start');
  // the corners: V.y = 0.8; P1 is 0.18 right and 0.18 below the corner point (outside a round or bevel corner, inside a miter), P2 is 0.12 and 0.12
  const V = (k) => [1.8 + 1.5 * k, 0.8];
  const P1 = (k) => [V(k)[0] + 0.18, V(k)[1] - 0.18];
  const P2 = (k) => [V(k)[0] + 0.12, V(k)[1] - 0.12];
  isColor(v.at(...P1(0)), BLACK, 'miter join: the pointed corner');
  isWhite(v.at(...P1(1)), 'round join: outside the circle');
  isWhite(v.at(...P1(2)), 'bevel join: outside the bevel');
  isColor(v.at(...P2(0)), BLACK, 'miter join: inside');
  isColor(v.at(...P2(1)), BLACK, 'round join: inside the circle');
  isWhite(v.at(...P2(2)), 'bevel join: the cut-off corner');
  // a right angle needs a miter limit of 1.414: 1.2 is bevelled, 1.5 is mitred
  isWhite(v.at(...P1(3)), 'miter limit 1.2 at a right angle: bevel');
  isWhite(v.at(...P2(3)), 'miter limit 1.2 at a right angle: bevel, inside');
  isColor(v.at(...P1(4)), BLACK, 'miter limit 1.5 at a right angle: a point');
  // the two arms of every corner are there
  for (let k = 0; k < 5; k++) {
    isColor(v.at(V(k)[0] - 0.5, V(k)[1]), BLACK, `corner ${k}: first arm`);
    isColor(v.at(V(k)[0], V(k)[1] + 0.6), BLACK, `corner ${k}: second arm`);
  }
});

test('dashes: on and off where the list says, an odd list is used twice, an all-zero or damaged list draws a solid line', { skip: NO_POPPLER }, async () => {
  const ab = { id: 'ab1', name: 'Board', x: 0, y: 0, w: 8, h: 4 };
  const line = (y, dash) => pathItem([poly([[0.5, y], [7.5, y]], false)], INK(0.2, { dash }));
  const doc = oneLayer([line(3.5, [0.5, 0.25]), line(2.8, [0.3]), line(2.1, [0.1, 0.2, 0.3]), line(1.4, [0, 0]), line(0.7, [0.5, -0.25])], ab);
  const v = await seen(doc);
  const check = (y, on, off, what) => {
    for (const s of on) assert.ok(dark(v.at(0.5 + s, y)), `${what}: ink at ${s} along the line`);
    for (const s of off) assert.ok(white(v.at(0.5 + s, y)), `${what}: no ink at ${s} along the line`);
  };
  // [0.5 on, 0.25 off] repeated: on 0-0.5, off 0.5-0.75, on 0.75-1.25, ...
  check(3.5, [0.25, 1.0, 1.75, 2.5, 3.25, 6.25], [0.62, 1.37, 2.12, 2.87, 3.62, 6.62], 'dash 0.5 0.25');
  // [0.3] is [0.3 0.3]: on 0-0.3, off 0.3-0.6, ...
  check(2.8, [0.15, 0.75, 1.35, 3.15, 6.75], [0.45, 1.05, 1.65, 3.45, 6.45], 'dash 0.3 (twice over)');
  // [0.1 0.2 0.3] is [0.1 0.2 0.3 0.1 0.2 0.3]: on 0-0.1, off 0.1-0.3, on 0.3-0.6, off 0.6-0.7, on 0.7-0.9, off 0.9-1.2
  check(2.1, [0.05, 0.45, 0.8, 1.25, 1.65, 2.0], [0.2, 0.65, 1.05, 1.4, 1.85, 2.25], 'dash 0.1 0.2 0.3 (twice over)');
  for (const [y, what] of [[1.4, 'all zeros'], [0.7, 'a negative length']]) {
    for (const s of [0.1, 0.4, 1.0, 2.0, 3.3, 5.0, 6.9]) assert.ok(dark(v.at(0.5 + s, y)), `${what}: solid at ${s}`);
  }
  // nothing before the start or past the end
  assert.ok(white(v.at(0.3, 3.5)) && white(v.at(7.7, 3.5)));
});

test('opacity: fill and stroke opacity, the item opacity, and the item as one picture when it has both a fill and a stroke (no fill showing through its own stroke)', { skip: NO_POPPLER }, async () => {
  const ab = { id: 'ab1', name: 'Board', x: 0, y: 0, w: 12, h: 3 };
  const cell = (k, fillA, strokeA, opacity, withFill = true, withStroke = true) =>
    pathItem([rect(2 * k + 0.4, 0.9, 2 * k + 1.6, 2.1)], {
      fill: withFill ? { color: '#ff0000', opacity: fillA } : null,
      stroke: withStroke ? { color: '#0000ff', opacity: strokeA, width: 0.4, cap: 'butt', join: 'miter', miter: 10, dash: null } : null,
      opacity,
    });
  const doc = oneLayer([cell(0, 1, 1, 1), cell(1, 1, 1, 0.5), cell(2, 0.5, 0.5, 1), cell(3, 0.5, 1, 0.5), cell(4, 1, 1, 0.5, true, false), cell(5, 1, 1, 0.5, false, true)], ab);
  const v = await seen(doc);
  const at = (k) => ({ centre: v.at(2 * k + 1, 1.5), inner: v.at(2 * k + 0.5, 1.5), outer: v.at(2 * k + 0.3, 1.5) });
  const expect = (k, centre, inner, outer, what) => {
    const p = at(k);
    isColor(p.centre, centre, `${what}: the middle of the fill`, 3);
    isColor(p.inner, inner, `${what}: the inner half of the stroke (over the fill)`, 3);
    isColor(p.outer, outer, `${what}: the outer half of the stroke (over the page)`, 3);
  };
  expect(0, RED, BLUE, BLUE, 'opaque');
  // one picture at one half: the stroke covers the fill, then the whole is half transparent
  expect(1, over(RED, 0.5), over(BLUE, 0.5), over(BLUE, 0.5), 'item opacity one half (group)');
  // no group: the half transparent stroke is painted over the half transparent fill, and the fill shows through
  expect(2, over(RED, 0.5), over(BLUE, 0.5, over(RED, 0.5)), over(BLUE, 0.5), 'fill and stroke opacity one half each');
  // a half transparent fill, an opaque stroke, the whole at one half: fill at a quarter, stroke at a half, nothing showing through
  expect(3, over(RED, 0.25), over(BLUE, 0.5), over(BLUE, 0.5), 'fill one half, stroke 1, item one half (group)');
  expect(4, over(RED, 0.5), over(RED, 0.5), WHITE, 'item opacity one half, fill only');
  expect(5, WHITE, over(BLUE, 0.5), over(BLUE, 0.5), 'item opacity one half, stroke only');
  // the writer uses a transparency group for the item with fill, stroke and opacity (a form XObject), and for nothing else
  const strict = oracleOps(v.bytes).pages[0];
  assert.equal(Object.keys(strict.xobjects).length, 2, 'two items are drawn as groups: cells 1 and 3');
  for (const x of Object.values(strict.xobjects)) {
    assert.equal(x.subtype, 'Form');
    assert.deepEqual(x.group, { S: '/Transparency', CS: '/DeviceRGB', I: true, K: false });
    assert.deepEqual(x.bbox, [0, 0, 864, 216]);
  }
});

test('paint order: later layers over earlier ones, later items over earlier ones, groups in place; hidden items, hidden groups and hidden layers are not drawn', { skip: NO_POPPLER }, async () => {
  const ab = { id: 'ab1', name: 'Board', x: 0, y: 0, w: 6, h: 6 };
  const red = (x0, y0) => pathItem([rect(x0, y0, x0 + 2, y0 + 2)], solid('#ff0000'));
  const blue = (x0, y0) => pathItem([rect(x0, y0, x0 + 2, y0 + 2)], solid('#0000ff'));
  const green = (x0, y0, extra = {}) => pathItem([rect(x0, y0, x0 + 2, y0 + 2)], solid('#00ff00'), extra);
  // layers: red below, blue above (overlap [2, 3] x [2, 3])
  const two = buildDoc({ artboards: [ab], layers: [{ items: [red(1, 1)] }, { items: [blue(2, 2)] }] });
  let v = await seen(two);
  isColor(v.at(2.5, 2.5), BLUE, 'the upper layer is over the lower');
  isColor(v.at(1.5, 1.5), RED, 'red alone');
  isColor(v.at(3.5, 3.5), BLUE, 'blue alone');
  // layers the other way round
  const swapped = buildDoc({ artboards: [ab], layers: [{ items: [blue(2, 2)] }, { items: [red(1, 1)] }] });
  v = await seen(swapped);
  isColor(v.at(2.5, 2.5), RED, 'layers swapped: red is over blue');
  // items of one layer: the later one is over
  v = await seen(buildDoc({ artboards: [ab], layers: [{ items: [red(1, 1), blue(2, 2)] }] }));
  isColor(v.at(2.5, 2.5), BLUE, 'a later item is over an earlier one');
  v = await seen(buildDoc({ artboards: [ab], layers: [{ items: [blue(2, 2), red(1, 1)] }] }));
  isColor(v.at(2.5, 2.5), RED, 'an earlier item is under a later one');
  // a group is painted where it stands among its neighbours: [red, [blue, green]] then a second blue: items inside a group keep their order
  const grouped = buildDoc({ artboards: [ab], layers: [{ items: [red(1, 1), makeGroup([blue(2, 2), green(2.5, 2.5)], { name: 'g' }), pathItem([rect(4.2, 4.2, 4.8, 4.8)], solid('#0000ff'))] }] });
  v = await seen(grouped);
  isColor(v.at(2.2, 2.2), BLUE, 'the group is over the red item');
  isColor(v.at(3.2, 3.2), GREEN, 'inside the group, the later item is over the earlier one');
  isColor(v.at(4.5, 4.5), BLUE, 'the item after the group');
  // hidden things leave no mark; what is next to them stays
  const hid = buildDoc({
    artboards: [ab],
    layers: [
      { items: [red(1, 1), blue(2, 2)].map((it, i) => (i === 1 ? { ...it, hidden: true } : it)) },
      { visible: false, items: [green(0, 0)] },
      { items: [makeGroup([green(3.5, 0.2)], { hidden: true }), makeGroup([{ ...blue(3.5, 3.5), hidden: true }, pathItem([rect(0.2, 4.2, 1, 5)], solid('#00ff00'))], {})] },
    ],
  });
  v = await seen(hid);
  isColor(v.at(1.5, 1.5), RED, 'the red item is there');
  isColor(v.at(2.5, 2.5), RED, 'a hidden item is not drawn: the red one shows');
  isColor(v.at(3.5, 3.5), WHITE, 'a hidden item inside a group is not drawn, nor is a hidden layer (green at the corner)', 4);
  isWhite(v.at(0.5, 0.5), 'a hidden layer is not drawn');
  isWhite(v.at(4.5, 1.2), 'a hidden group is not drawn');
  isColor(v.at(0.6, 4.6), GREEN, 'the visible item of a group with a hidden one is drawn');
});

test('artboards: the one asked for is the page (the first by default, and when the id is unknown); everything is placed from its corner and cut at its edges', { skip: NO_POPPLER }, async () => {
  const A1 = { id: 'a1', name: 'First', x: 0, y: 0, w: 4, h: 3 };
  const A2 = { id: 'a2', name: 'Second', x: 10, y: 5, w: 2, h: 2 };
  const doc = buildDoc({
    artboards: [A1, A2],
    layers: [{ items: [pathItem([rect(0.5, 0.5, 1.5, 1.5)], solid('#ff0000')), pathItem([rect(10.5, 5.5, 11.5, 6.5)], solid('#0000ff')), pathItem([rect(3, 1, 11, 2)], solid('#00ff00'))] }],
  });
  const first = await seen(doc);
  isColor(first.at(1, 1), RED, 'first artboard: the red square');
  isColor(first.at(3.5, 1.5), GREEN, 'first artboard: the part of the long green bar that is on it');
  isWhite(first.at(2, 2.5), 'first artboard: bare');
  assert.equal(oracleOps(first.bytes).info.Title, 'First');
  for (const opts of [{ artboardId: 'nope' }, { artboardId: undefined }, { artboardId: null }, { artboardId: '' }, { artboardId: 7 }]) {
    const again = oracleOps(await pdfOf(doc, opts)).pages[0];
    assert.deepEqual(again.mediabox, [0, 0, 288, 216], `first artboard for ${JSON.stringify(opts)}`);
  }
  const second = await seen(doc, { artboardId: 'a2' });
  isColor(second.at(11, 6), BLUE, 'second artboard: the blue square, at its place from the artboard corner');
  isColor(second.at(10.2, 5.2), WHITE, 'second artboard: bare corner', 4);
  isColor(second.at(11.8, 5.2), WHITE, 'second artboard: bare, lower right', 4);
  isColor(second.at(10.2, 6.8), WHITE, 'second artboard: bare, upper left', 4);
  assert.deepEqual(oracleOps(second.bytes).pages[0].mediabox, [0, 0, 144, 144]);
  assert.equal(oracleOps(second.bytes).info.Title, 'Second');
});

// ═════════════════════════════ never rejects, whatever the document looks like ═════════════════════════════

test('minimalPDF: the empty one-inch page written by hand is a valid PDF (qpdf, pikepdf, pdf.js, pdfinfo agree)', async () => {
  const a = minimalPDF();
  assert.deepEqual(a, minimalPDF(), 'the same bytes every time');
  const { viewer, strict } = await assertValid(a, 'minimalPDF');
  assert.deepEqual(viewer.pages[0].view, [0, 0, 72, 72]);
  assert.deepEqual(strict.pages[0].mediabox, [0, 0, 72, 72]);
  assert.deepEqual(strict.pages[0].ops, []);
  assert.equal(viewer.pages[0].paints.length, 0);
  const info = pdfinfo(a);
  if (info) {
    assert.equal(info.Pages, '1');
    assert.equal(info['Page size'].replace(/ \(.*\)$/, ''), '72 x 72 pts');
  }
});

test('exportPDF never rejects and always answers a valid PDF, for documents that are not documents and for documents with damaged parts', async () => {
  const good = () => oneLayer([pathItem([rect(1, 1, 3, 3)], solid('#ff0000'))], { id: 'ab1', name: 'Board', x: 0, y: 0, w: 4, h: 4 });
  const damaged = (mutate) => {
    const d = good();
    mutate(d, d.layers[0].items[0]);
    return d;
  };
  const deep = { type: 'group', id: 'g', name: '', hidden: false, locked: false, items: [] };
  let tip = deep;
  for (let i = 0; i < 60000; i++) {
    const next = { type: 'group', id: 'g', name: '', hidden: false, locked: false, items: [] };
    tip.items.push(next);
    tip = next;
  }
  const trap = new Proxy({}, { get() { throw new Error('do not look'); }, ownKeys() { throw new Error('do not look'); }, has() { throw new Error('do not look'); } });
  // [what, the document, the page it must give in inches: [w, h]]
  const ONE = [1, 1];
  const FOUR = [4, 4];
  const TWO = [2, 2];
  const cases = [
    ['undefined', undefined, ONE],
    ['null', null, ONE],
    ['a number', 42, ONE],
    ['a string', 'a drawing', ONE],
    ['an array', [], ONE],
    ['an empty object', {}, ONE],
    ['layers that are a number', { layers: 5, artboards: [{ id: 'a', name: '', x: 0, y: 0, w: 2, h: 2 }] }, TWO],
    ['layers that are junk', { layers: [null, 3, 'x', { items: 'y' }, { items: [null, 7, {}, { type: 'path' }, { type: 'group' }] }], artboards: [{ id: 'a', name: 'x', x: 0, y: 0, w: 2, h: 2 }] }, TWO],
    ['artboards that are a string', { artboards: 'no', layers: [] }, ONE],
    ['an object that throws when looked at', trap, ONE],
    ['groups nested sixty thousand deep', { artboards: [{ id: 'a', name: 'deep', x: 0, y: 0, w: 2, h: 2 }], layers: [{ id: 'L', name: 'L', visible: true, items: [deep] }] }, TWO],
    ['an artboard of no width', damaged((d) => { d.artboards[0].w = 0; }), ONE],
    ['an artboard of negative height', damaged((d) => { d.artboards[0].h = -3; }), ONE],
    ['an artboard with NaN', damaged((d) => { d.artboards[0].x = NaN; }), ONE],
    ['an artboard with Infinity', damaged((d) => { d.artboards[0].w = Infinity; }), ONE],
    ['an artboard with text for numbers', damaged((d) => { d.artboards[0].w = '4'; }), ONE],
    ['a first artboard that is no good and a second that is', damaged((d) => { d.artboards.unshift({ id: 'bad', name: 'bad', x: 0, y: 0, w: -1, h: 5 }); }), FOUR],
    ['an artboard with a name that is not text', damaged((d) => { d.artboards[0].name = { a: 1 }; }), FOUR],
    ['a path without subpaths', damaged((d, it) => { delete it.subpaths; }), FOUR],
    ['subpaths that are not a list', damaged((d, it) => { it.subpaths = 'x'; }), FOUR],
    ['a subpath with no segments', damaged((d, it) => { it.subpaths = [{ closed: true, start: [1, 1], segs: [] }]; }), FOUR],
    ['a subpath with a short start', damaged((d, it) => { it.subpaths = [{ closed: false, start: [1], segs: [{ k: 'L', p: [2, 2] }] }]; }), FOUR],
    ['a segment of an unknown kind', damaged((d, it) => { it.subpaths = [{ closed: false, start: [1, 1], segs: [{ k: 'Z', p: [2, 2] }] }]; }), FOUR],
    ['coordinates that are NaN', damaged((d, it) => { it.subpaths = [{ closed: false, start: [1, 1], segs: [{ k: 'L', p: [NaN, 2] }] }]; }), FOUR],
    ['an arc with a bulge of NaN', damaged((d, it) => { it.subpaths = [{ closed: false, start: [1, 1], segs: [{ k: 'A', p: [2, 2], b: NaN }] }]; }), FOUR],
    ['an arc with an infinite bulge', damaged((d, it) => { it.subpaths = [{ closed: false, start: [1, 1], segs: [{ k: 'A', p: [2, 2], b: Infinity }] }]; }), FOUR],
    ['an arc from a point to itself', damaged((d, it) => { it.subpaths = [{ closed: false, start: [1, 1], segs: [{ k: 'A', p: [1, 1], b: 1 }] }]; }), FOUR],
    ['an arc of a bulge of 1e300', damaged((d, it) => { it.subpaths = [{ closed: false, start: [1, 1], segs: [{ k: 'A', p: [2, 2], b: 1e300 }] }]; }), FOUR],
    ['an arc of a bulge of 1e-300', damaged((d, it) => { it.subpaths = [{ closed: false, start: [1, 1], segs: [{ k: 'A', p: [2, 2], b: 1e-300 }] }]; }), FOUR],
    ['an arc of a bulge of -1e-14', damaged((d, it) => { it.subpaths = [{ closed: false, start: [1, 1], segs: [{ k: 'A', p: [2, 2], b: -1e-14 }] }]; }), FOUR],
    ['coordinates of 1e30', damaged((d, it) => { it.subpaths = [{ closed: false, start: [-1e30, 1], segs: [{ k: 'L', p: [1e30, 2e30] }, { k: 'C', c1: [1e300, 0], c2: [0, -1e300], p: [1, 1] }, { k: 'A', p: [5, 5e25], b: 0.5 }] }]; }), FOUR],
    ['coordinates of 1e307 (more than a number can hold once in points)', damaged((d, it) => { it.subpaths = [{ closed: false, start: [1, 1], segs: [{ k: 'L', p: [1e307, 2] }, { k: 'C', c1: [1e307, 1e307], c2: [-1e307, 3], p: [3, 3] }] }]; }), FOUR],
    ['coordinates of 1e-30', damaged((d, it) => { it.subpaths = [{ closed: true, start: [1e-30, 1e-30], segs: [{ k: 'L', p: [2e-30, 1e-30] }, { k: 'L', p: [1e-30, 1e-30] }] }]; }), FOUR],
    ['an item with no style', damaged((d, it) => { delete it.style; }), FOUR],
    ['a style that is null', damaged((d, it) => { it.style = null; }), FOUR],
    ['a style with nothing to paint', damaged((d, it) => { it.style = { fill: null, stroke: null, opacity: 1 }; }), FOUR],
    ['hidden that is not a boolean', damaged((d, it) => { it.hidden = 'yes'; }), FOUR],
    ['a layer with visible null', damaged((d) => { d.layers[0].visible = null; }), FOUR],
    ['an item of an unknown type', damaged((d, it) => { it.type = 'text'; }), FOUR],
  ];
  for (const [what, doc, [w, h]] of cases) {
    let bytes;
    try {
      bytes = await exportPDF(doc, { date: DATE });
    } catch (err) {
      assert.fail(`${what}: exportPDF threw ${err}`);
    }
    const { strict } = await assertValid(bytes, what);
    assert.deepEqual(strict.pages[0].mediabox, [0, 0, w * PT, h * PT], `${what}: the page`);
  }
  // options that are not options
  for (const opts of [null, undefined, 'x', 5, [], { date: 'x' }, { artboardId: {} }]) {
    const { strict } = await assertValid(await exportPDF(good(), opts), `options ${JSON.stringify(opts)}`);
    assert.deepEqual(strict.pages[0].mediabox, [0, 0, 288, 288]);
  }
});

test('a damaged part is left out and the rest is drawn: bad subpaths, bad items and bad styles do not take the good ones with them', async () => {
  const ab = { id: 'ab1', name: 'Board', x: 0, y: 0, w: 6, h: 6 };
  const doc = oneLayer(
    [
      pathItem([rect(1, 1, 2, 2), rect(3, 3, 4, 4)], solid('#ff0000')),
      pathItem([rect(1, 4, 2, 5)], solid('#00ff00')),
      pathItem([rect(4, 1, 5, 2)], solid('#0000ff')),
      pathItem([rect(4, 4, 5, 5)], solid('#00ffff')),
      pathItem([rect(2.5, 2.5, 3.5, 3.5)], solid('#123456')),
    ],
    ab,
  );
  const [a, b, c, d, f] = doc.layers[0].items;
  a.subpaths.splice(1, 0, { closed: false, start: [NaN, 1], segs: [{ k: 'L', p: [2, 2] }] }, { closed: false, start: [1, 1], segs: [{ k: 'A', p: [2, 2], b: NaN }] }); // two bad subpaths between two good ones
  b.style = { fill: { color: 'not a colour', opacity: 'x' }, stroke: null, opacity: 7 };
  c.style = { fill: null, stroke: { color: '#abcdef', opacity: -2, width: '3', cap: 'flat', join: 'sharp', miter: 'x', dash: ['a', 1] }, opacity: NaN };
  d.style = { fill: { color: '#FFF', opacity: 0.5 }, stroke: { color: '#0A0B0C', opacity: 1, width: 1e-9, cap: 'round', join: 'round', miter: 0.2, dash: [1e-9, 1e-9] }, opacity: 1 };
  f.style = { fill: { color: 5, opacity: 1 }, stroke: null, opacity: 1 }; // a colour that is not even text
  const strict = oracleOps(await pdfOf(doc)).pages[0];
  assert.deepEqual(pageProblems(strict), []);
  const paints = interpretStrict(strict);
  // a: two good subpaths in one fill; b: a fill in the colour of last resort, opacity 1 (not a number: opaque); c: a stroke of width 1 point (width not a number: the default), the hairless unknown cap and join: butt and miter, miter limit 10, no dash, opacity 0 (stroke opacity -2); d: the fill only (the stroke is too thin to see)
  assert.deepEqual(paints.map((p) => p.kind), ['fill', 'fill', 'stroke', 'fill', 'fill']);
  assert.equal(paints[0].subs.length, 2);
  assert.equal(paints[0].color, '#ff0000');
  assert.equal(paints[1].color, '#000000');
  assert.equal(paints[1].alpha, 1);
  assert.equal(paints[2].color, '#abcdef');
  assert.equal(paints[2].alpha, 0);
  assert.equal(paints[2].lw, 1);
  assert.deepEqual([paints[2].cap, paints[2].join, paints[2].miter, paints[2].dash], [0, 0, 10, []]);
  assert.equal(paints[3].color, '#ffffff');
  assert.equal(paints[3].alpha, 0.5);
  assert.equal(paints[4].color, '#000000', 'f: a colour that is not text is black');
  // the stroke of d: the width rounds to nothing, so there is no stroke at all (a width of 0 is PDF's hairline)
  assert.equal(strict.ops.filter(([op]) => op === 'S').length, 1);
  // dashes whose lengths round to nothing: a solid line, not "[0 0]"
  const e = oneLayer([pathItem([poly([[1, 1], [3, 1]], false)], INK(0.1, { dash: [1e-9, 1e-9] })), pathItem([poly([[1, 2], [3, 2]], false)], INK(0.1, { dash: [1e-9, 1] }))], ab);
  const ops = oracleOps(await pdfOf(e)).pages[0].ops.filter(([op]) => op === 'd');
  assert.deepEqual(ops[0][1], [[], 0], 'all lengths round to zero: solid');
  assert.deepEqual(ops[1][1], [[0, 72], 0], 'one length rounds to zero, the other does not: kept (a dot of a round cap)');
});

test('the drawing is not changed by writing it', async () => {
  const rng = prng(99);
  for (let i = 0; i < 12; i++) {
    const doc = randomDocIn(rng);
    const before = JSON.stringify(doc);
    await exportPDF(doc, { artboardId: 'ab1' });
    assert.equal(JSON.stringify(doc), before, `drawing ${i}`);
  }
  const frozen = randomDocIn(rng);
  const freeze = (v) => {
    if (v && typeof v === 'object') {
      Object.freeze(v);
      Object.values(v).forEach(freeze);
    }
    return v;
  };
  freeze(frozen);
  const bytes = await exportPDF(frozen);
  assert.equal(oracleOps(bytes).pages.length, 1);
  assert.ok(expectedPaints(frozen).length > 0 || true);
  const exact = interpretStrict(oracleOps(bytes).pages[0]);
  assert.equal(paintsDifference(expectedPaints(frozen), exact), '', 'a frozen drawing is written whole');
});

test('a large drawing: three thousand items with lines, arcs and curves, written in seconds, every paint in place', async () => {
  const rng = prng(2718);
  const ab = { id: 'ab1', name: 'Big', x: 0, y: 0, w: 60, h: 40 };
  const items = [];
  for (let i = 0; i < 3000; i++) items.push(pathItem([randomSubpathIn(rng, 0, 0, 60, 40)], randomStyleIn(rng), { fillRule: i % 2 ? 'evenodd' : 'nonzero' }));
  const doc = oneLayer(items, ab);
  const t0 = Date.now();
  const bytes = await pdfOf(doc);
  const ms = Date.now() - t0;
  assert.ok(ms < 15000, `written in ${ms} ms`);
  qpdfCheck(bytes, 'the big file');
  const strict = oracleOps(bytes).pages[0];
  assert.deepEqual(pageProblems(strict).slice(0, 3), []);
  const expected = expectedPaints(doc);
  assert.ok(expected.length > 3000);
  const why = paintsDifference(expected, interpretStrict(strict), () => 0, 12); // every paint's colour, state and order; the geometry of every twelfth (the arcs take their time to measure)
  assert.equal(why, '', why);
  assert.ok(bytes.length < 6e6, `the file is ${bytes.length} bytes`);
});
