// The look. src/styles/theme.css is a BYTE COPY of JD PDF's (the JDcad logo look), so AlmostVector looks the same standalone
// and inside the JDcad hub. jdvector.css must stay hub-embeddable: every rule lives under .jdv-root.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const readBytes = (rel) => fs.readFileSync(path.join(ROOT, rel));
const readText = (rel) => readBytes(rel).toString('utf8');
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// sha256 of AlmostPDF's src/styles/theme.css (as of AlmostPDF 0.2.0), computed on 2026-10-10 (`sha256sum`) when AlmostVector's
// copy was made. If JD PDF's theme changes on purpose, copy the new file over src/styles/theme.css and change this value
// in the same commit; never edit theme.css here on its own.
const JDPDF_THEME_SHA256 = '822068cb4dca3c6cd979212f92eccc532b7a67aa49f0db7b7afb6030e18ae2fd';

test('theme.css is a byte copy of JD PDF theme.css (hard-coded sha256)', () => {
  assert.equal(sha256(readBytes('src/styles/theme.css')), JDPDF_THEME_SHA256);
});

const sibling = path.join(ROOT, '..', 'JDPDF', 'src', 'styles', 'theme.css');
test('theme.css equals the JD PDF checkout next to this one, when there is one', { skip: !fs.existsSync(sibling) && 'no ../JDPDF checkout here' }, () => {
  assert.ok(readBytes('src/styles/theme.css').equals(fs.readFileSync(sibling)), `src/styles/theme.css differs from ${sibling}`);
  assert.equal(sha256(fs.readFileSync(sibling)), JDPDF_THEME_SHA256, 'JD PDF changed its theme.css: see the comment above JDPDF_THEME_SHA256');
});

test('theme.css has both schemes the page switches between', () => {
  const css = readText('src/styles/theme.css');
  assert.match(css, /:root\[data-theme="dark"\]/);
  assert.match(css, /:root\[data-theme="light"\]/);
  for (const v of ['--app-bg', '--panel-bg', '--text', '--accent', '--border']) assert.ok(css.includes(`${v}:`), `${v} is defined`);
});

test('app.css pulls in theme.css first, then jdvector.css', () => {
  const css = readText('src/styles/app.css');
  const theme = css.indexOf("@import './theme.css'");
  const module_ = css.indexOf("@import './jdvector.css'");
  assert.ok(theme >= 0 && module_ > theme, 'app.css: @import theme.css, then @import jdvector.css');
});

// ───────────────────────────── a small CSS reader (rules, at-rules, selector lists) ─────────────────────────────

/** `css` without comments (strings are kept: a comment marker inside a string stays). */
function stripCssComments(css) {
  let out = '';
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < css.length && css[j] !== c) j += css[j] === '\\' ? 2 : 1;
      out += css.slice(i, j + 1);
      i = j;
    } else if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end < 0 ? css.length : end + 1;
      out += ' ';
    } else out += c;
  }
  return out;
}

/** Index of the `}` that closes the `{` at `open` (braces inside strings and url() do not count). */
function matchingBrace(css, open) {
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    const c = css[i];
    if (c === '"' || c === "'") {
      i++;
      while (i < css.length && css[i] !== c) i += css[i] === '\\' ? 2 : 1;
    } else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i;
  }
  throw new Error('unbalanced { in css');
}

/** Splits a selector list at its top-level commas (commas inside (), [] and strings stay). */
function splitSelectors(prelude) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < prelude.length; i++) {
    const c = prelude[i];
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < prelude.length && prelude[j] !== c) j += prelude[j] === '\\' ? 2 : 1;
      cur += prelude.slice(i, j + 1);
      i = j;
      continue;
    }
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    if (c === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/**
 * Every style rule's selectors, and every at-rule, of a stylesheet.
 * @returns {{ selectors: string[][], atRules: { name: string, prelude: string }[] }}
 */
export function readCss(source) {
  const css = stripCssComments(source);
  const selectors = [];
  const atRules = [];
  (function walk(text) {
    let i = 0;
    while (i < text.length) {
      while (i < text.length && /\s/.test(text[i])) i++;
      if (i >= text.length) break;
      let j = i;
      let paren = 0;
      while (j < text.length && !(paren === 0 && (text[j] === '{' || text[j] === ';'))) {
        if (text[j] === '"' || text[j] === "'") {
          const q = text[j++];
          while (j < text.length && text[j] !== q) j += text[j] === '\\' ? 2 : 1;
        } else if (text[j] === '(') paren++;
        else if (text[j] === ')') paren--;
        j++;
      }
      const prelude = text.slice(i, j).trim();
      if (text[j] === ';' || j >= text.length) {
        if (prelude.startsWith('@')) atRules.push({ name: /^@([\w-]+)/.exec(prelude)[1], prelude });
        i = j + 1;
        continue;
      }
      const close = matchingBrace(text, j);
      const body = text.slice(j + 1, close);
      if (prelude.startsWith('@')) {
        const name = /^@([\w-]+)/.exec(prelude)[1];
        atRules.push({ name, prelude });
        if (name === 'media' || name === 'supports' || name === 'layer' || name === 'container') walk(body); // nested style rules
      } else selectors.push(splitSelectors(prelude));
      i = close + 1;
    }
  })(css);
  return { selectors, atRules };
}

test('readCss: rules, selector lists, nested @media, keyframes steps are not selectors', () => {
  const css = `
    /* .not-a-rule { x: y } */
    @charset "utf-8";
    .a, .b:is(.c, .d), .e[data-x="1,2"] { content: "}{"; color: red }
    @media (max-width: 600px) { .f { color: blue } .g, .h { top: 0 } }
    @keyframes spin { from { opacity: 0 } 50% { opacity: .5 } to { opacity: 1 } }
    .i { background: url("a{b}.png") }
  `;
  const { selectors, atRules } = readCss(css);
  assert.deepEqual(selectors, [['.a', '.b:is(.c, .d)', '.e[data-x="1,2"]'], ['.f'], ['.g', '.h'], ['.i']]);
  assert.deepEqual(atRules.map((a) => a.name), ['charset', 'media', 'keyframes']);
  assert.throws(() => readCss('.a { color: red'), /unbalanced/);
});

// ───────────────────────────── jdvector.css: hub-embeddable ─────────────────────────────

test('jdvector.css: every selector sits under .jdv-root (it can be dropped into the JDcad hub page)', () => {
  const { selectors, atRules } = readCss(readText('src/styles/jdvector.css'));
  assert.ok(selectors.length > 20, `the module stylesheet has rules (${selectors.length} found)`);
  const bad = selectors.flat().filter((s) => !/^\.jdv-root(?![\w-])/.test(s));
  assert.deepEqual(bad, [], `selectors outside .jdv-root would restyle the hub page: ${bad.join(' | ')}`);
  for (const a of atRules) assert.ok(a.name === 'keyframes' || a.name === 'media', `jdvector.css may only hold rules, @media and @keyframes, not @${a.name}`);
  for (const a of atRules.filter((x) => x.name === 'keyframes')) assert.match(a.prelude, /^@keyframes jdv-[\w-]+$/, 'keyframe names start with jdv- (no clash with the hub)');
});

test('jdvector.css and app.css only use variables that theme.css (or the module itself) defines', () => {
  const files = ['src/styles/theme.css', 'src/styles/jdvector.css', 'src/styles/app.css'].map((f) => stripCssComments(readText(f)));
  const defined = new Set(files.flatMap((css) => [...css.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1])));
  const missing = new Set();
  for (const css of files.slice(1)) {
    for (const m of css.matchAll(/var\(\s*(--[\w-]+)\s*([,)])/g)) {
      if (m[2] === ')' && !defined.has(m[1])) missing.add(m[1]); // no fallback and nothing defines it
    }
  }
  assert.deepEqual([...missing], [], `undefined CSS variables: ${[...missing].join(', ')}`);
  assert.ok(defined.has('--app-bg') && defined.has('--panel-bg'), 'the theme variables were read');
});

/** The declarations of the rule whose selector list holds `selector` (comments already stripped; flat rules only), sorted, or null. */
function declarationsOf(css, selector) {
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1].split(',').map((x) => x.trim()).includes(selector)) return m[2].split(';').map((d) => d.trim().replace(/\s+/g, ' ')).filter(Boolean).sort();
  }
  return null;
}

const jdpdfCss = path.join(ROOT, '..', 'JDPDF', 'src', 'styles', 'jdpdf.css');
test('jdvector.css: the base layer\'s property row and dialog text are JD PDF\'s values (kept in step), when its checkout is next to this one', { skip: !fs.existsSync(jdpdfCss) && 'no ../JDPDF checkout here' }, () => {
  const mine = stripCssComments(readText('src/styles/jdvector.css'));
  const theirs = stripCssComments(fs.readFileSync(jdpdfCss, 'utf8'));
  for (const [a, b] of [['.jdv-root .jdv-prow', '.jdpdf .jp-prow'], ['.jdv-root .jdv-prow.col', '.jdpdf .jp-prow.col'], ['.jdv-root .jdv-dlg-text', '.jdpdf .jp-dlg-text']]) {
    const x = declarationsOf(mine, a);
    const y = declarationsOf(theirs, b);
    assert.ok(x && y, `both stylesheets have a rule for ${a} / ${b}`);
    assert.deepEqual(x, y, `${a} is not JD PDF's ${b}: the Properties panel's own values belong in the editor layer, after the "editor's own parts" banner`);
  }
});

test('jdvector.css: text a person can select in a dialog has one class, .jdv-dlg-text (a field has its own rule)', () => {
  const css = stripCssComments(readText('src/styles/jdvector.css'));
  const selectable = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (/(^|[;\s])user-select:\s*text\b/.test(m[2])) selectable.push(...m[1].split(',').map((x) => x.trim()));
  }
  assert.deepEqual(selectable.sort(), ['.jdv-root .jdv-dlg-text', '.jdv-root .jdv-input'], 'user-select: text is written for the dialog text class and for fields, nothing else');
});

test('jdvector.css keeps the family values (font, sizes) the workspace is laid out with', () => {
  const css = stripCssComments(readText('src/styles/jdvector.css'));
  assert.match(css, /"Segoe UI", system-ui/);
  assert.match(css, /grid-template-columns:\s*44px minmax\(0, ?1fr\) 260px/);
  assert.match(css, /grid-template-rows:\s*32px 30px minmax\(0, ?1fr\) 24px/);
});
