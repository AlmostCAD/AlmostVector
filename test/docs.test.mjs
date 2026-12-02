// When a developer note docs/core-api.md is present it must name every export of the core files it covers and every command; without it these checks skip.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listCommands } from '../src/core/commands/registry.js';
import '../src/core/engine.js'; // defines every command

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// The note is optional: without the file the two checks below skip.
const DOC_PATH = path.join(ROOT, 'docs', 'core-api.md');
const HAVE_DOC = fs.existsSync(DOC_PATH);
const DOC = HAVE_DOC ? fs.readFileSync(DOC_PATH, 'utf8') : '';
const SKIP = HAVE_DOC ? false : 'there is no docs/core-api.md here';

/** The doc split at its ## / ### headings: [{ heading, files: Set of `x/y.js` named in the heading, text }]. */
function sections(md) {
  const out = [];
  for (const line of md.split('\n')) {
    if (/^#{2,3} /.test(line)) out.push({ heading: line, files: new Set([...line.matchAll(/`([\w/]+\.js)`/g)].map((m) => m[1])), text: '' });
    else if (out.length) out.at(-1).text += `${line}\n`;
  }
  return out;
}

/** Names exported by a source file (functions, consts, classes, `export { a, b }` lists). */
function exportsOf(src) {
  const names = new Set();
  for (const m of src.matchAll(/^export\s+(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
  for (const m of src.matchAll(/^export\s*\{([^}]*)\}/gm)) for (const n of m[1].split(',')) if (n.trim()) names.add(n.trim().split(/\s+as\s+/).pop());
  return names;
}

const mentions = (text, name) => new RegExp(`(^|[^\\w$])${name.replace(/\$/g, '\\$')}([^\\w$]|$)`).test(text);

// The files the core API document covers (the io files are documented by whoever writes them).
const COVERED = [
  'geom/vec.js', 'geom/mat.js', 'geom/arc.js', 'geom/seg.js', 'geom/path.js', 'geom/intersect.js', 'geom/fit.js', 'geom/biarc.js', 'geom/arcfit.js',
  'geom/offset.js', 'geom/boolean.js',
  'units.js', 'color.js', 'doc/model.js', 'doc/style.js', 'doc/shapes.js', 'doc/select.js', 'history.js', 'engine.js',
  'commands/registry.js', 'commands/index.js', 'commands/util.js', 'commands/pathedit.js',
];

test('core-api.md: every export of the covered core files is named in the section of its file', { skip: SKIP }, () => {
  const secs = sections(DOC);
  const problems = [];
  for (const rel of COVERED) {
    const own = secs.filter((s) => s.files.has(rel));
    if (!own.length) {
      problems.push(`${rel}: the document has no section with this file in its heading`);
      continue;
    }
    const text = own.map((s) => s.text).join('\n');
    for (const name of exportsOf(fs.readFileSync(path.join(ROOT, 'src', 'core', rel), 'utf8'))) {
      if (!mentions(text, name)) problems.push(`${rel}: ${name} is not in its section of docs/core-api.md`);
    }
  }
  assert.deepEqual(problems, []);
});

test('core-api.md: every defined command is in the catalogue table, with its id in backticks', { skip: SKIP }, () => {
  // a row of the table starts with the id(s) in its first cell (a row can hold two: "`object.unlockAll` / `object.showAll`")
  const firstCells = DOC.split('\n').filter((l) => l.startsWith('| `')).map((l) => l.split('|')[1]);
  const missing = listCommands().map((c) => c.id).filter((id) => !firstCells.some((cell) => cell.includes(`\`${id}\``)));
  assert.deepEqual(missing, [], 'commands without a row in the catalogue table');
});
