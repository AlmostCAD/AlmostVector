// Nothing personal and no other company's product names in what goes to the source host: no person's name, e-mail or
// Windows user folder anywhere, and other companies' products named only where the program reads or writes their files
// (a .rvt model, a .dwg drawing) or a file format's own words need them (a PDF font's registry). A comparison with
// another program is written as what this program does instead.
// The words themselves are not written here either: only short hashes of them,
// matched against every word of every published file, whole and split at capitals (fooBar -> foo, bar).
// Add a word: node -e "console.log(require('crypto').createHash('sha256').update('<lower-case word>').digest('hex').slice(0, 16))"
// The developer notes that stay off the source host (NOT_PUBLISHED) and third-party license texts are not read.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

/** Paths that stay on the developer's machines: the source host gets the repository without them. */
export const NOT_PUBLISHED = [
  /^ARCHITECTURE\.md$/, /^AGENTS\.md$/, /^CLAUDE\.md$/, /^INTEGRATION\.md$/, /^docs\//, /^scratch\//,
  /^e2e\/qa\/(?!bug_)/,
];
/** Third-party texts we may not change (licenses, notices, vendored code). */
const THIRD_PARTY = [/(^|\/)(LICENSE|NOTICE|COPYING)[^/]*$/i, /third-party/i, /(^|\/)license-texts\//, /^vendor\/[^/]+\/(?!SOURCE\.txt$)/];

/** A person's name, e-mail or user folder. */
const PERSONAL = new Set(['136c67657614311f', '251b91de0ed9af1a', 'b729a1b36757b1f0', '4a26cc3e6bc008c8']);
/** Other companies' products: never named. */
const BRANDS = new Set([
  'f5d36c673cea1d80', '8ae56be495a96f1f', '3754796f9b15f688', 'bd4bdbe846085acf', '1ec201e53077ee19', '063de0773639dd9f',
  '78921cb5cc3ef08e', '65db8c764322e4f5', '3f4a09b92ccf3382', '2769cdab1cd69e1b', 'de6e48a12bf667e2', 'b52829d16074505e',
  '320d597682ed208c', '69a11ff2a38f377b', '5971b0dc06256600', '5f37acd72c2cc038', '9044b6bac0e6d022', '559054694ada46f5',
  '544582bc2aa10dec', '46b64f53eaf054af', '82ba7e1f6f4171d3', 'd9dda6b4cb6fe8c9', '285f4698cec5ddc0', 'fd54f15539f2004d',
  'b5608c8abb38bbf2', '4ffac0d0d5caef6e',
]);
/** A company named only in a file format's own words (a PDF font's registry and ordering, the glyph list). */
const FORMAT_VENDOR = new Set(['ee9021c84f33366b']);
const FORMAT_VENDOR_OK = /registry|ordering|glyph|encoding|identity|cidsysteminfo|cmap|\bafm\b/i;
/** Named only where the program reads or writes that program's files. */
const FORMAT_BRANDS = new Set(['de4e9e60784006b2', '50f08e64c5a6192c']);
const FORMAT_WORDS = new Set(['rvt', 'rfa', 'dwg', 'dxf', 'ifc']);
/** Files whose whole job is one of those formats (the readers and their tests). */
const FORMAT_FILES = [/rvt/i, /dwg/i, /ifc/i];

/** A value older versions saved in a person's files, read so those files keep opening: the line says so with this comment. */
const OLDER_SAVES = /\/\/ older saves\b|# older saves\b/;

const TEXT = /\.(m?js|cjs|json|md|html|css|py|ps1|cmd|bat|nsh|yml|yaml|txt|csv|svg|sh|xml)$/i;

const hashes = new Map();
function hash(word) {
  let h = hashes.get(word);
  if (h === undefined) { h = crypto.createHash('sha256').update(word).digest('hex').slice(0, 16); hashes.set(word, h); }
  return h;
}

/** The words of a line, lower case: each whole word, and its parts split at capitals and digits (fooBar -> foo, bar). */
export function words(line) {
  const out = [];
  for (const tok of line.match(/[A-Za-z0-9]+/g) || []) {
    const low = tok.toLowerCase();
    out.push(low);
    if (tok !== low || /[0-9]/.test(tok)) {
      const parts = tok.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g);
      if (parts && parts.length > 1) for (const p of parts) out.push(p.toLowerCase());
    }
  }
  return out;
}
const has = (set, ws) => ws.some((w) => set.has(hash(w)));

/** The files the source host gets: tracked, minus the developer notes and third-party texts. */
export function published() {
  const files = execFileSync('git', ['-C', ROOT, 'ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean);
  return files.filter((f) => !NOT_PUBLISHED.some((r) => r.test(f)) && !THIRD_PARTY.some((r) => r.test(f)));
}

/** Every line that breaks the rule: [{ file, line, kind }] (kind: file name | personal | brand | format brand). */
export function offences(files = published()) {
  const out = [];
  for (const f of files) {
    const formatFile = FORMAT_FILES.some((r) => r.test(f));
    const fw = words(f);
    if (has(PERSONAL, fw) || has(BRANDS, fw) || has(FORMAT_VENDOR, fw) || (!formatFile && has(FORMAT_BRANDS, fw))) {
      out.push({ file: f, line: 0, kind: 'file name' });
    }
    if (!TEXT.test(f)) continue;
    let text;
    try { text = fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch { continue; }
    text.split('\n').forEach((l, i) => {
      const ws = words(l);
      if (!ws.length) return;
      if (has(PERSONAL, ws)) out.push({ file: f, line: i + 1, kind: 'personal' });
      else if (OLDER_SAVES.test(l)) return;
      else if (has(BRANDS, ws) || (has(FORMAT_VENDOR, ws) && !FORMAT_VENDOR_OK.test(l))) out.push({ file: f, line: i + 1, kind: 'brand' });
      else if (!formatFile && has(FORMAT_BRANDS, ws) && !ws.some((w) => FORMAT_WORDS.has(w))) out.push({ file: f, line: i + 1, kind: 'format brand' });
    });
  }
  return out;
}

test('no person\'s name and no other company\'s product names in what is published (file names and text)', () => {
  const hits = offences();
  const show = hits.slice(0, 40).map((h) => `${h.file}:${h.line} (${h.kind})`).join('\n');
  assert.equal(hits.length, 0, `${hits.length} lines:\n${show}`);
});

test('the word check splits names written together and leaves other words alone', () => {
  assert.deepEqual(words('fooBar BAZQux x2y'), ['foobar', 'foo', 'bar', 'bazqux', 'baz', 'qux', 'x2y', 'x', '2', 'y']);
  assert.equal(has(FORMAT_VENDOR, words('/Registry (X) /Ordering (Identity)')), false);
});
