// The name (AlmostCAD 0.109.0): everything a user reads says AlmostVector, never the old names JD Vector, JDcad or JD PDF.
// Internal names stay (the repo, module and file names, the .jdv format id `jdvector`, window.jdvector, jdvectorHost, prefs keys),
// and so do comments: this scans the words in code and data (strings), the page, the styles' content strings, package.json, and
// the catalog and tool registry as the program builds them (menu titles, entries, tool names, hints and tips), the way
// test/no-names.test.mjs scans for other companies' names.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCatalog, labelOf } from '../src/app/catalog/index.js';
import { listTools } from '../src/app/tools/index.js';
import { APP_NAME } from '../src/app/app.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
// the old names, as words: "JD Vector", "JDcad" / "JDCAD", "JD PDF" / "JDPDF" (an identifier like jdvector or window.jdvector is not one)
const OLD = /\bJD[ -]?Vector\b|\bJDcad\b|\bJDCAD\b|\bJD[ -]?PDF\b/g;
const ABOUT_JD = /\bJD\b/g; // the old logo words ("JD" + "Vector")

/** Source text without its comments (block comments, and // to the end of a line when it starts a comment, not a URL). */
export function withoutComments(text, ext) {
  let t = text.replace(/\/\*[\s\S]*?\*\//g, '');
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') t = t.replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
  return t;
}

/** [{ line, text }] of every old name in `text` (1-based). */
export function findOldNames(text) {
  const hits = [];
  text.split(/\r\n|\r|\n/).forEach((line, i) => {
    if (OLD.test(line) || ABOUT_JD.test(line)) hits.push({ line: i + 1, text: line.trim().slice(0, 100) });
    OLD.lastIndex = 0;
    ABOUT_JD.lastIndex = 0;
  });
  return hits;
}

function filesUnder(rel, out = []) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) return out;
  if (fs.statSync(abs).isFile()) return out.push(rel), out;
  for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
    const child = `${rel}/${ent.name}`;
    if (ent.isDirectory()) filesUnder(child, out);
    else if (/\.(js|mjs|cjs|json|html|css|svg)$/i.test(ent.name)) out.push(child);
  }
  return out;
}

test('names: the finder sees each old name and leaves identifiers and comments alone', () => {
  assert.equal(findOldNames('title: "JD Vector"').length, 1);
  assert.equal(findOldNames('Part of the JDcad family').length, 1);
  assert.equal(findOldNames('see JD PDF').length, 1);
  assert.equal(findOldNames('h("div", "JD", h("span", "Vector"))').length, 1, 'the old logo words');
  assert.deepEqual(findOldNames('window.jdvector, jdvectorHost, format: "jdvector", PREFS_KEY = "jdvector.prefs"'), []);
  assert.deepEqual(findOldNames(withoutComments('/* JD Vector */\n// JD PDF says\nconst a = 1; // JDcad\nconst u = "http://x";', '.js')), []);
});

test('names: nothing a user reads says JD Vector, JDcad or JD PDF (src, the page, the desktop shell, package.json)', () => {
  const files = [...new Set(['src', 'electron', 'package.json'].flatMap((r) => filesUnder(r)))].sort();
  assert.ok(files.includes('src/app/dialogs/about.js') && files.includes('src/index.html') && files.includes('src/data/svg.json') && files.includes('electron/main.cjs'));
  const bad = [];
  for (const f of files) {
    const text = withoutComments(fs.readFileSync(path.join(ROOT, f), 'utf8'), path.extname(f).toLowerCase());
    for (const h of findOldNames(text)) bad.push(`${f}:${h.line} ${h.text}`);
  }
  assert.deepEqual(bad, [], 'an old name is still in what a user reads');
});

test('names: the menus, entries, tools, hints and tips as built say AlmostVector where they name the program', () => {
  const app = { session: { undoLabel: () => '', redoLabel: () => '' } };
  const cat = buildCatalog();
  const words = [APP_NAME];
  for (const m of cat.menus) words.push(m.title);
  for (const e of cat.entries.values()) {
    try { words.push(String(labelOf(e, app))); } catch { /* a label that needs the document */ }
  }
  for (const d of listTools()) words.push(d.title, typeof d.hint === 'string' ? d.hint : '', d.tip || '');
  assert.deepEqual(findOldNames(words.join('\n')), []);
  assert.equal(APP_NAME, 'AlmostVector');
  assert.ok(cat.entries.get('help.about') && labelOf(cat.entries.get('help.about'), app) === 'About AlmostVector');
});

test('names: About says AlmostVector (title, logo, suite line), the page and package carry the name, and package-lock.json the same version', () => {
  const about = fs.readFileSync(path.join(ROOT, 'src/app/dialogs/about.js'), 'utf8');
  assert.match(about, /title: 'ABOUT ALMOSTVECTOR'/);
  assert.match(about, /'Almost', h\('span', 'Vector'\)/);
  assert.match(about, /Part of the AlmostCAD suite\./);
  const html = fs.readFileSync(path.join(ROOT, 'src/index.html'), 'utf8');
  assert.match(html, /<title>AlmostVector<\/title>/);
  assert.match(html, /Almost<span>Vector<\/span>/);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.productName, 'AlmostVector');
  assert.match(pkg.description, /^AlmostVector - .*AlmostCAD suite/);
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'src/data/svg.json'), 'utf8')).pdf.producer, 'AlmostVector');
});
