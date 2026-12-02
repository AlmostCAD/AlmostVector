// Layering (the table in test/layers-table.md, "Layering"), checked on the files that exist right now (src/core is written
// while this runs: a file the table lists but nobody has written yet is fine, a file nobody listed is not):
//   1. every src/**/*.js and electron/** file is listed in the table, in exactly one layer;
//   2. a file imports only its own or a lower layer (src/data/*.json may be imported from anywhere);
//   3. nothing under src imports a Node built-in or Electron (it all runs in the page);
//   4. nothing in src/core mentions window, document, navigator, electron or require( in its CODE (comments and string
//      text are fine: "the document" is a word the model uses all the time), nor the other page / Node-only globals.
// Imports are read by esbuild itself (every specifier it would resolve: import / export-from / import() / require()),
// so comments and strings can never fake or hide one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const toPosix = (p) => p.split(path.sep).join('/');

// ───────────────────────────── the layer table ─────────────────────────────

/** 'a/{b,c}.js' -> ['a/b.js', 'a/c.js'] (nested braces too). */
export function expandBraces(pattern) {
  const m = /\{([^{}]*)\}/.exec(pattern);
  if (!m) return [pattern];
  return m[1].split(',').flatMap((alt) => expandBraces(pattern.slice(0, m.index) + alt + pattern.slice(m.index + m[0].length)));
}

/** '*' = anything but '/', '**' = anything; everything else literal. */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        re += '.*';
        i++;
      } else re += '[^/]*';
    } else re += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** The rows `| L<n> | `glob`, `glob` ... |` of the "Layering" section: [{ layer, globs: [...], res: [RegExp] }]. */
export function parseLayerTable(markdown) {
  const section = markdown.split(/^## Layering[^\n]*$/m)[1];
  if (section === undefined) throw new Error('the layer table has no "## Layering" section');
  const body = section.split(/^## /m)[0];
  const rows = [];
  for (const line of body.split(/\r?\n/)) {
    const m = /^\|\s*L(\d+)\s*\|(.*)\|\s*$/.exec(line);
    if (!m) continue;
    const globs = [...m[2].matchAll(/`([^`]+)`/g)].flatMap((g) => expandBraces(g[1]));
    rows.push({ layer: Number(m[1]), globs, res: globs.map(globToRegExp) });
  }
  return rows;
}

/** @returns {{ layer: number } | { layer: null, why: string }} for a repo-relative posix path. */
export function layerOf(table, rel) {
  const layers = new Set();
  for (const row of table) if (row.res.some((re) => re.test(rel))) layers.add(row.layer);
  if (layers.size === 1) return { layer: [...layers][0] };
  if (layers.size === 0) return { layer: null, why: 'is not listed in the layer table' };
  return { layer: null, why: `is listed in more than one layer (${[...layers].map((l) => `L${l}`).join(', ')})` };
}

const isNodeBuiltin = (spec) => {
  if (spec.startsWith('node:')) return true;
  const name = spec.split('/')[0];
  return builtinModules.includes(spec) || builtinModules.includes(name);
};
const isDataJson = (rel) => /^src\/data\/[^/]+\.json$/.test(rel);

/** The problem when `rel` is not in the table (or in two layers), else []. */
export function checkListed(table, rel) {
  const here = layerOf(table, rel);
  return here.layer === null ? [`${rel} ${here.why}: add it to the table in test/layers-table.md`] : [];
}

/** Layer rule: a file imports only its own or a lower layer (src/data/*.json from anywhere). `imports` are raw specifiers. */
export function checkLayerImports(table, rel, imports) {
  const here = layerOf(table, rel);
  if (here.layer === null) return []; // checkListed reports that
  const problems = [];
  for (const spec of imports) {
    if (!spec.startsWith('.') && !spec.startsWith('/')) continue;
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec));
    if (isDataJson(target)) continue;
    const there = layerOf(table, target);
    if (there.layer === null) problems.push(`${rel} imports ${spec} (${target}) which ${there.why}`);
    else if (there.layer > here.layer) problems.push(`${rel} (L${here.layer}) imports ${spec} (L${there.layer}): a file may import only its own or a lower layer`);
  }
  return problems;
}

/** Runtime rule: nothing under src imports a Node built-in or Electron (electron/** may). */
export function checkRuntimeImports(rel, imports) {
  if (!rel.startsWith('src/')) return [];
  const problems = [];
  for (const spec of imports) {
    if (spec.startsWith('.') || spec.startsWith('/')) continue;
    if (isNodeBuiltin(spec)) problems.push(`${rel} imports the Node built-in "${spec}": everything under src runs in the page (core also runs in Node tests)`);
    else if (spec === 'electron' || spec.startsWith('electron/')) problems.push(`${rel} imports "${spec}": only electron/** may (the page reaches it through src/host.js)`);
  }
  return problems;
}

/** All three rules for one file. */
export const checkImports = (table, rel, imports) => [...checkListed(table, rel), ...checkLayerImports(table, rel, imports), ...checkRuntimeImports(rel, imports)];

// ───────────────────────────── reading imports (esbuild) ─────────────────────────────

/** Every module specifier esbuild would resolve in `abs`, or { error } when the file does not parse. */
async function readImports(abs) {
  const specs = [];
  try {
    await build({
      entryPoints: [abs], bundle: true, write: false, logLevel: 'silent', format: 'esm',
      plugins: [{
        name: 'collect-imports',
        setup(b) {
          b.onResolve({ filter: /.*/ }, (args) => {
            if (args.kind === 'entry-point') return undefined;
            specs.push(args.path);
            return { path: args.path, external: true };
          });
        },
      }],
    });
  } catch (err) {
    const first = err && err.errors && err.errors[0];
    return { error: first ? `${first.text}${first.location ? ` (line ${first.location.line})` : ''}` : String((err && err.message) || err) };
  }
  return { specs };
}

// ───────────────────────────── the code scanner: what is code, what is not ─────────────────────────────

// After one of these words a "/" starts a regular expression ("return /x/"), after any other word it is a division.
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);

/**
 * `src` with comments, string text, template text and regular-expression bodies replaced by spaces (newlines kept, so
 * the result has the same length and the same lines). Code inside ${...} of a template stays. Limits: a "/" right
 * after ")" or "}" is read as a division, and after "++" / "--" as a regex start; a regex that does not close on its
 * line is read as a division.
 */
export function stripNonCode(src) {
  const n = src.length;
  const blank = (s) => s.replace(/[^\r\n]/g, ' ');
  let out = '';
  let i = 0;
  let prev = ''; // the last non-blank code character
  let prevWord = ''; // the identifier that ends at prev ('' when prev is not part of one)
  let depth = 0; // { } depth inside the current ${ } expression
  const stack = []; // depths of the enclosing ${ } expressions

  /** Reads template text from `from` up to the closing backtick or the next ${ ; returns where it stopped. */
  const templateText = (from) => {
    let j = from;
    while (j < n) {
      if (src[j] === '\\') j += 2;
      else if (src[j] === '`') return { end: j + 1, expr: false, textEnd: j };
      else if (src[j] === '$' && src[j + 1] === '{') return { end: j + 2, expr: true, textEnd: j };
      else j++;
    }
    return { end: n, expr: false, textEnd: n };
  };

  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') {
      let j = i;
      while (j < n && src[j] !== '\n' && src[j] !== '\r') j++;
      out += ' '.repeat(j - i);
      i = j;
    } else if (c === '/' && d === '*') {
      const close = src.indexOf('*/', i + 2);
      const j = close < 0 ? n : close + 2;
      out += blank(src.slice(i, j));
      i = j;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n' && src[j] !== '\r') j += src[j] === '\\' ? 2 : 1;
      j = Math.min(j, n);
      const closed = src[j] === c;
      out += c + blank(src.slice(i + 1, j)) + (closed ? c : '');
      i = closed ? j + 1 : j;
      prev = c;
      prevWord = '';
    } else if (c === '`') {
      const t = templateText(i + 1);
      out += `\`${blank(src.slice(i + 1, t.textEnd))}${t.expr ? '${' : t.end > t.textEnd ? '`' : ''}`;
      i = t.end;
      if (t.expr) {
        stack.push(depth);
        depth = 0;
      }
      prev = t.expr ? '{' : '`';
      prevWord = '';
    } else if (c === '{') {
      depth++;
      out += c;
      i++;
      prev = c;
      prevWord = '';
    } else if (c === '}') {
      if (stack.length && depth === 0) {
        // the ${ } expression ends: back into the template text
        const t = templateText(i + 1);
        out += `}${blank(src.slice(i + 1, t.textEnd))}${t.expr ? '${' : t.end > t.textEnd ? '`' : ''}`;
        i = t.end;
        if (!t.expr) depth = stack.pop();
        prev = t.expr ? '{' : '`';
      } else {
        depth = Math.max(0, depth - 1);
        out += c;
        i++;
        prev = c;
      }
      prevWord = '';
    } else if (c === '/') {
      const regexStart = prev === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev) || (/[\w$]/.test(prev) && REGEX_AFTER_WORD.has(prevWord));
      let end = -1;
      if (regexStart) {
        let j = i + 1;
        let inClass = false;
        while (j < n && src[j] !== '\n' && src[j] !== '\r') {
          const ch = src[j];
          if (ch === '\\') {
            j += 2;
            continue;
          }
          if (ch === '[') inClass = true;
          else if (ch === ']') inClass = false;
          else if (ch === '/' && !inClass) {
            end = j;
            break;
          }
          j++;
        }
      }
      if (end >= 0) {
        let k = end + 1;
        while (k < n && /[A-Za-z]/.test(src[k])) k++; // flags
        out += `/${' '.repeat(end - i - 1)}/${' '.repeat(k - end - 1)}`;
        i = k;
        prev = ')'; // a value: the next "/" divides
      } else {
        out += c;
        i++;
        prev = c;
      }
      prevWord = '';
    } else if (/[A-Za-z_$]/.test(c)) {
      let j = i + 1;
      while (j < n && /[\w$]/.test(src[j])) j++;
      out += src.slice(i, j);
      prevWord = src.slice(i, j);
      prev = src[j - 1];
      i = j;
    } else if (/[0-9]/.test(c)) {
      let j = i + 1;
      while (j < n && /[\w.]/.test(src[j])) j++;
      out += src.slice(i, j);
      prev = src[j - 1];
      prevWord = '';
      i = j;
    } else {
      out += c;
      if (!/\s/.test(c)) {
        prev = c;
        prevWord = '';
      }
      i++;
    }
  }
  return out;
}

/** The names core code must not use (window and friends are the page's, require / Buffer / process are Node's). */
const CORE_FORBIDDEN = [
  { re: /\b(window|document|navigator|electron)\b/g, why: 'the page / the desktop shell' },
  { re: /\brequire\s*\(/g, why: 'require( is CommonJS: use import' },
  { re: /\b(localStorage|sessionStorage|indexedDB|DOMParser|XMLSerializer|XMLHttpRequest|requestAnimationFrame|OffscreenCanvas|Path2D)\b/g, why: 'a page-only API' },
  { re: /\b(Buffer|__dirname|__filename)\b/g, why: 'a Node-only global' },
  { re: /\bprocess\s*\.\s*(env|argv|platform|versions|cwd|exit|nextTick|stdout|stderr|hrtime)\b/g, why: 'Node-only process' },
];

/** [{ line, name, why }] for every forbidden name in the CODE of `source`. */
export function findForbidden(source) {
  const code = stripNonCode(source);
  const hits = [];
  for (const { re, why } of CORE_FORBIDDEN) {
    for (const m of code.matchAll(re)) hits.push({ line: code.slice(0, m.index).split('\n').length, name: m[0].replace(/\s+/g, ''), why });
  }
  return hits.sort((a, b) => a.line - b.line);
}

// ───────────────────────────── the files that exist ─────────────────────────────

function walk(rel, test_) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) return [];
  const out = [];
  for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
    const child = `${rel}/${ent.name}`;
    if (ent.isDirectory()) out.push(...walk(child, test_));
    else if (ent.isFile() && test_(ent.name)) out.push(child);
  }
  return out.sort();
}
const isScript = (name) => /\.(js|mjs|cjs)$/.test(name);

const table = parseLayerTable(fs.readFileSync(path.join(ROOT, 'test', 'layers-table.md'), 'utf8'));
const files = [...walk('src', isScript), ...walk('electron', isScript)];
const analysis = new Map(); // rel -> { specs } | { error }
for (const rel of files) analysis.set(rel, await readImports(path.join(ROOT, rel)));
const coreFiles = files.filter((f) => f.startsWith('src/core/'));

// ───────────────────────────── tests: the real tree ─────────────────────────────

test('layers: the table in test/layers-table.md parses into L0..L5 with the files it names', () => {
  assert.deepEqual(table.map((r) => r.layer), [0, 1, 2, 3, 4, 5]);
  const expect = {
    'src/core/geom/vec.js': 0, 'src/core/geom/arcfit.js': 0, 'src/core/units.js': 0, 'src/core/color.js': 0,
    'src/core/doc/model.js': 1, 'src/core/doc/select.js': 1,
    'src/core/history.js': 2, 'src/core/engine.js': 2, 'src/core/commands/registry.js': 2, 'src/core/geom/offset.js': 2, 'src/core/geom/boolean.js': 2,
    'src/core/io/jdv.js': 3, 'src/core/io/dxf-export.js': 3,
    'src/app/workspace.js': 4, 'src/app/tools/pen.js': 4, 'src/host.js': 4,
    'src/index.js': 5, 'src/main.js': 5, 'electron/main.cjs': 5, 'electron/preload.cjs': 5,
  };
  for (const [rel, layer] of Object.entries(expect)) assert.deepEqual(layerOf(table, rel), { layer }, rel);
  assert.equal(layerOf(table, 'src/core/geom/mystery.js').layer, null, 'a core file nobody listed is not in any layer');
});

test('layers: every source file parses (esbuild reads its imports)', () => {
  const broken = [...analysis].filter(([, a]) => a.error).map(([rel, a]) => `${rel}: ${a.error}`);
  assert.deepEqual(broken, []);
  assert.ok(files.includes('src/main.js') && files.includes('electron/main.cjs'), 'the scan found the shell files');
});

test('layers: every source file is listed in the layer table, in one layer', () => {
  assert.deepEqual(files.flatMap((rel) => checkListed(table, rel)), []);
});

test('layers: a file imports only its own or a lower layer (src/data/*.json from anywhere)', () => {
  assert.deepEqual(files.flatMap((rel) => checkLayerImports(table, rel, analysis.get(rel).specs || [])), []);
});

test('layers: nothing under src imports a Node built-in or Electron', () => {
  assert.deepEqual(files.flatMap((rel) => checkRuntimeImports(rel, analysis.get(rel).specs || [])), []);
});

test('layers: src/core code never mentions window, document, navigator, electron or require(', () => {
  const problems = [];
  for (const rel of coreFiles) {
    for (const h of findForbidden(fs.readFileSync(path.join(ROOT, rel), 'utf8'))) {
      problems.push(`${rel}:${h.line}: "${h.name}" (${h.why}). Core runs unchanged in Node tests and in the page; rename it, or move the code up to src/app`);
    }
  }
  assert.deepEqual(problems, []);
});

test('layers: the scanner reads every source file as balanced code with its lines intact', () => {
  const open = { '(': ')', '[': ']', '{': '}' };
  const bad = [];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const code = stripNonCode(src);
    if (code.length !== src.length || [...src].some((c, i) => (c === '\n') !== (code[i] === '\n'))) bad.push(`${rel}: the scanner changed the line structure`);
    const stack = [];
    for (const c of code) {
      if (open[c]) stack.push(open[c]);
      else if (c === ')' || c === ']' || c === '}') {
        if (stack.pop() !== c) {
          bad.push(`${rel}: brackets do not balance after scanning (a regex literal, string or template is misread: see stripNonCode)`);
          break;
        }
      }
    }
    if (stack.length && !bad.some((b) => b.startsWith(`${rel}:`))) bad.push(`${rel}: ${stack.length} unclosed bracket(s) after scanning (see stripNonCode)`);
  }
  assert.deepEqual(bad, []);
});

// ───────────────────────────── tests: the checkers themselves ─────────────────────────────

test('layers: brace expansion and globs', () => {
  assert.deepEqual(expandBraces('src/core/geom/{vec,mat}.js'), ['src/core/geom/vec.js', 'src/core/geom/mat.js']);
  assert.deepEqual(expandBraces('{a,b}/{c,d}'), ['a/c', 'a/d', 'b/c', 'b/d']);
  assert.deepEqual(expandBraces('plain.js'), ['plain.js']);
  assert.ok(globToRegExp('src/app/**').test('src/app/tools/pen.js'));
  assert.ok(!globToRegExp('src/core/io/*.js').test('src/core/io/deep/x.js'), '* stops at a slash');
  assert.ok(globToRegExp('src/core/io/*.js').test('src/core/io/jdv.js'));
  assert.ok(!globToRegExp('src/host.js').test('src/hostXjs'), 'the dot is literal');
});

test('layers: the table parser reads a table and refuses a missing section', () => {
  const md = '# T\n## Layering (x)\n| Layer | Files |\n|---|---|\n| L0 | `a/{b,c}.js`, `d/*.js` |\n| L1 | `e/**` (notes), `f.js` |\nprose\n## Other\n| L9 | `z.js` |\n';
  const t = parseLayerTable(md);
  assert.deepEqual(t.map((r) => [r.layer, r.globs]), [[0, ['a/b.js', 'a/c.js', 'd/*.js']], [1, ['e/**', 'f.js']]]);
  assert.throws(() => parseLayerTable('# nothing here'), /no "## Layering" section/);
  const dup = parseLayerTable('## Layering\n| L0 | `a.js` |\n| L1 | `a.js` |\n');
  assert.match(layerOf(dup, 'a.js').why, /more than one layer \(L0, L1\)/);
});

test('layers: checkImports catches upward imports, unlisted files, Node built-ins and Electron in src', () => {
  const t = parseLayerTable(fs.readFileSync(path.join(ROOT, 'test', 'layers-table.md'), 'utf8'));
  const ok = (rel, imports) => assert.deepEqual(checkImports(t, rel, imports), [], `${rel} <- ${imports}`);
  const bad = (rel, imports, re) => {
    const p = checkImports(t, rel, imports);
    assert.ok(p.length >= 1 && re.test(p.join('\n')), `${rel} <- ${imports}: ${p.join(' | ') || 'no problem found'}`);
  };
  ok('src/core/geom/seg.js', ['./vec.js', './arc.js']);
  ok('src/core/geom/seg.js', ['immer']);
  ok('src/core/doc/model.js', ['../geom/path.js', '../../data/artboards.json']);
  ok('src/core/commands/path.js', ['../geom/offset.js', '../doc/model.js', './registry.js']);
  ok('src/app/panels.js', ['../core/engine.js', '../host.js', './dialogs.js']);
  ok('src/main.js', ['./host.js', './index.js']);
  ok('src/index.js', ['./app/workspace.js']);
  ok('electron/main.cjs', ['electron', 'node:path', 'fs']);
  bad('src/core/geom/vec.js', ['../doc/model.js'], /\(L0\) imports \.\.\/doc\/model\.js \(L1\)/);
  bad('src/core/doc/model.js', ['../commands/registry.js'], /\(L1\) imports .* \(L2\)/);
  bad('src/core/geom/path.js', ['./boolean.js'], /\(L0\) imports .* \(L2\)/);
  bad('src/core/io/jdv.js', ['../../app/workspace.js'], /\(L3\) imports .* \(L4\)/);
  bad('src/app/panels.js', ['../index.js'], /\(L4\) imports .* \(L5\)/);
  bad('src/core/engine.js', ['./not-listed.js'], /which is not listed in the layer table/);
  bad('src/core/brand-new.js', [], /is not listed in the layer table: add it to the table in test\/layers-table\.md/);
  bad('src/core/geom/vec.js', ['node:fs'], /Node built-in "node:fs"/);
  bad('src/core/geom/vec.js', ['fs'], /Node built-in "fs"/);
  bad('src/core/geom/vec.js', ['path'], /Node built-in "path"/);
  bad('src/app/dialogs.js', ['fs/promises'], /Node built-in "fs\/promises"/);
  bad('src/app/dialogs.js', ['electron'], /imports "electron"/);
  bad('src/core/io/pdf-export.js', ['./x.json'], /not listed in the layer table/); // only src/data/*.json is exempt
});

test('layers: readImports sees real imports only (comments and strings cannot fake or hide one)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jdv-layers-probe-'));
  try {
    const file = path.join(dir, 'probe.js');
    fs.writeFileSync(file, [
      "// import fake1 from './comment.js';",
      "const s = \"import x from './string.js'\";",
      "import a from './a.js';",
      "export { b } from '../b.js';",
      "import 'side-effect';",
      "const lazy = () => import('./lazy.js');",
      "const t = `${'./template.js'}`;",
      'export default [a, s, lazy, t];',
    ].join('\n'));
    const r = await readImports(file);
    assert.deepEqual([...r.specs].sort(), ['../b.js', './a.js', './lazy.js', 'side-effect']);
    fs.writeFileSync(file, 'const = ;');
    assert.ok((await readImports(file)).error, 'a syntax error is reported, not thrown');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('layers: stripNonCode drops comments, strings, templates and regex bodies and keeps real code', () => {
  const names = (src) => findForbidden(src).map((h) => h.name);
  // comments and strings
  assert.deepEqual(names('a(); // window and document\n/* navigator\n electron */ b();'), []);
  assert.deepEqual(names("const m = 'the window' + \"the document\" + 'it\\'s window';"), []);
  assert.deepEqual(names('const x = "unterminated window\nconst y = 1;'), [], 'a string ends at its line');
  // real uses survive
  assert.deepEqual(names('const w = window.innerWidth;'), ['window']);
  assert.deepEqual(names('x = document.body; y = navigator.userAgent; z = require("fs");'), ['document', 'navigator', 'require(']);
  assert.deepEqual(names("const e = require('electron');"), ['require(']);
  assert.deepEqual(names('const q = localStorage.getItem(1); const b = Buffer.from(x); const p = process.env.HOME;'), ['localStorage', 'Buffer', 'process.env']);
  assert.deepEqual(names('const ok = path.process(x); const w = windowSize; const doc = documentModel;'), [], 'whole identifiers only');
  // templates: text is not code, ${ } is
  assert.deepEqual(names('const t = `the window and document`;'), []);
  assert.deepEqual(names('const t = `size ${window.innerWidth} of the document`;'), ['window']);
  assert.deepEqual(names('const t = `a ${`b ${document} c`} d ${navigator}`;'), ['document', 'navigator']);
  assert.deepEqual(names('const t = `esc \\` window \\${ document }`;'), [], 'escaped backtick and escaped ${ stay text');
  assert.deepEqual(names('const t = `${ {a: window}.a }`;'), ['window'], 'braces inside ${ } do not end it early');
  // regex literals vs division
  assert.deepEqual(names('const r = /window|document/.test(s);'), []);
  assert.deepEqual(names('const r = /[/]window/g, k = /\\/document/;'), []);
  assert.deepEqual(names('const r = a ? /window/ : /x/; return /document/i.test(s);'), []);
  assert.deepEqual(names('const half = total / window.width / 2;'), ['window'], 'a division is not a regex');
  assert.deepEqual(names('const h = (a + b) / window.height;'), ['window']);
  assert.deepEqual(names('const k = list[0] / document.x;'), ['document']);
  assert.deepEqual(names('const k = 4 / navigator.x / 2;'), ['navigator']);
  assert.deepEqual(names('let u = a /* c */ / window.x;'), ['window']);
  assert.deepEqual(names('const bad = x / 2; // /window/\nconst y = window;'), ['window']);
  // lines are kept
  const src = 'a\n/* one\ntwo */\nconst s = `x\ny ${window} z`;\nconst d = document;';
  assert.equal(stripNonCode(src).length, src.length);
  assert.deepEqual(findForbidden(src).map((h) => [h.name, h.line]), [['window', 5], ['document', 6]]);
  assert.deepEqual(findForbidden('a\r\nb\r\nwindow').map((h) => h.line), [3], 'CRLF files keep their line numbers');
});
