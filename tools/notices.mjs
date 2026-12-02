/**
 * Third-party license notices.
 *
 * AlmostVector ships other people's code (immer, path-bool, pdf-lib, fast-xml-parser and what they use). MIT, ISC, BSD and the
 * other licenses on the list all ask the same of a copy: the copyright line and the permission text travel with it. esbuild
 * drops legal comments from the bundle (build.mjs says legalComments: 'none'), so this module does that duty from esbuild's
 * metafile instead:
 *
 *   bundledPackages(metafiles, { base })   the packages under node_modules that put code into the bundle (a package whose
 *                                          every file was tree-shaken away is not in the bundle and is not listed)
 *   collectNotices({ metafiles, base })    -> { entries, problems }   each entry: name, version, license, files [{ name, text }]
 *   buildNotices({ metafiles, base, title, intro })  -> { text, entries }   the text of the notices file; throws a
 *                                          NoticesError (every problem listed at once) when a bundled package has no license
 *                                          file, declares a license that is not on the list, or has a file that does not read
 *                                          as the license it declares
 *   EXTRAS                                 works that are used but are not npm packages (a ported method, a data table): their
 *                                          notices are added to the file from tools/license-texts/
 *
 * build.mjs writes dist/third-party-licenses.txt from it (the About box's "Open-Source Licenses" shows that file) and
 * tools/pack-win.mjs writes THIRD-PARTY-NOTICES.txt into the installer kit for what patch-exe.cjs bundles. Plain Node (fs, path):
 * esbuild is not imported here, so the unit tests can feed it a metafile of their own making.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Plain code-unit order, so the file reads the same on every machine (no locale tables). */
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The license families that may ship ("MIT, Apache-2.0, BSD, ISC, Zlib, Boost, Unlicense or CC0"), each with the SPDX
 * ids that stand for it. test/licenses.test.mjs keeps this list and the license policy in ATTRIBUTION.md in step. 0BSD ("BSD Zero Clause", what tslib
 * is) is counted in the BSD family: it is the ISC text without even the notice condition, so it asks for less than a license
 * that is on the list. GPL, AGPL and LGPL are not here, so a package under one of them fails the build.
 */
export const LICENSE_FAMILIES = Object.freeze({
  MIT: ['MIT'],
  'Apache-2.0': ['Apache-2.0'],
  BSD: ['BSD-2-Clause', 'BSD-3-Clause', '0BSD'],
  ISC: ['ISC'],
  Zlib: ['Zlib'],
  Boost: ['BSL-1.0'],
  Unlicense: ['Unlicense'],
  CC0: ['CC0-1.0'],
});
const ALLOWED_IDS = new Set(Object.values(LICENSE_FAMILIES).flat().map((id) => id.toLowerCase()));
/** Is this one SPDX id on the list? (SPDX ids are not case sensitive.) */
export const isAllowedId = (id) => ALLOWED_IDS.has(String(id).toLowerCase());

/**
 * Packages whose npm download carries no license file. The text kept in tools/license-texts/ is the LICENSE of the package's own
 * repository, used only while the package itself ships none, and only for the license the package declares.
 */
export const SUPPLIED = Object.freeze({
  // "files" in its package.json lists only src and README.md; package.json says "license": "MIT" and the README "MIT". Used by fast-xml-parser.
  '@nodable/entities': Object.freeze({ license: 'MIT', file: 'nodable-entities.LICENSE', source: 'https://github.com/nodable/val-parsers/blob/main/LICENSE' }),
});

/**
 * Works that are used but are not npm packages, so no bundle file list names them. Their notices come from tools/license-texts/ and
 * are written into the notices file after the packages. ATTRIBUTION.md says the same (test/licenses.test.mjs checks that they agree).
 * `files` are names in tools/license-texts/; the license expression has to be on the list, and one of the files has to read as it.
 */
export const EXTRAS = Object.freeze([
  Object.freeze({
    name: 'cavalier_contours',
    license: 'MIT OR Apache-2.0',
    source: 'https://github.com/jbuckmccready/cavalier_contours',
    note: 'The Offset Path command (src/core/geom/offset.js) is a JavaScript port of the method of this Rust library.',
    files: Object.freeze(['cavalier_contours.LICENSE-MIT', 'apache-2.0.LICENSE']),
  }),
  Object.freeze({
    name: 'ezdxf',
    license: 'MIT',
    source: 'https://github.com/mozman/ezdxf',
    note: 'The standard DXF color table in src/data/dxf.json (indexes 1 to 249) was read from this Python library.',
    files: Object.freeze(['ezdxf.LICENSE']),
  }),
]);

/** What a license text says when it is the license it claims to be (whitespace folded, lower case): one telling sentence per id. */
const READS_AS = Object.freeze({
  mit: /permission is hereby granted, free of charge, to any person obtaining a copy/,
  'apache-2.0': /apache license,? version 2\.0/,
  'bsd-2-clause': /redistribution and use in source and binary forms, with or without modification, are permitted/,
  'bsd-3-clause': /redistribution and use in source and binary forms, with or without modification, are permitted[\s\S]*neither the name/,
  '0bsd': /permission to use, copy, modify, and(?:\/or)? distribute this software for any purpose with or without fee is hereby granted\./,
  isc: /permission to use, copy, modify, and(?:\/or)? distribute this software for any purpose with or without fee is hereby granted, provided that/,
  zlib: /this software is provided ['’]as-is['’], without any express or implied warranty/,
  'bsl-1.0': /boost software license/,
  unlicense: /this is free and unencumbered software released into the public domain/,
  'cc0-1.0': /cc0 1\.0 universal|creative commons legal code[\s\S]*cc0/,
});

/** A license text shorter than this is a pointer ("see the website"), not the text. */
const MIN_TEXT = 100;

export class NoticesError extends Error {
  constructor(problems) {
    super(`${problems.length === 1 ? 'A license problem' : `${problems.length} license problems`}:\n  ${problems.join('\n  ')}`);
    this.name = 'NoticesError';
    this.problems = problems;
  }
}

// ───────────────────────────── which packages are in the bundle ─────────────────────────────

/** 'node_modules/@scope/pkg/dist/a.js' -> { name: '@scope/pkg', dir: 'node_modules/@scope/pkg' }; null for a file outside node_modules. The innermost node_modules counts. */
export function packageOf(file) {
  const f = String(file).replace(/\\/g, '/');
  const at = f.lastIndexOf('node_modules/');
  if (at < 0) return null;
  const parts = f.slice(at + 'node_modules/'.length).split('/');
  const name = parts[0].startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  if (!name || name.endsWith('/') || name.startsWith('.') || parts.length < (name.includes('/') ? 3 : 2)) return null; // a folder, not a file in a package
  return { name, dir: f.slice(0, at + 'node_modules/'.length) + name };
}

/**
 * The packages in node_modules that put code into the output of the builds `metafiles` (one esbuild metafile, or a list of them).
 * Files are read as esbuild names them, relative to `base` (the build's absWorkingDir). Resolves [{ name, dir }] with an absolute
 * dir, one per folder: two versions of the same package, if a bundle ever holds both, are two entries.
 */
export function bundledPackages(metafiles, { base = process.cwd() } = {}) {
  const found = new Map();
  for (const metafile of [].concat(metafiles)) {
    for (const output of Object.values(metafile?.outputs || {})) {
      for (const [file, info] of Object.entries(output.inputs || {})) {
        if (!(info && info.bytesInOutput > 0)) continue;
        const pkg = packageOf(file);
        if (pkg) found.set(path.resolve(base, pkg.dir), pkg.name);
      }
    }
  }
  return [...found].map(([dir, name]) => ({ dir, name })).sort((a, b) => byText(a.dir, b.dir));
}

// ───────────────────────────── what each one says about its license ─────────────────────────────

/** The license a package.json declares, as one SPDX expression: "license": "MIT", { "type": "MIT" } or the old "licenses": [...]. '' when it says nothing. */
export function declaredLicense(pkg) {
  const one = (l) => (typeof l === 'string' ? l.trim() : l && typeof l.type === 'string' ? l.type.trim() : '');
  const single = one(pkg?.license);
  if (single) return single;
  const list = Array.isArray(pkg?.licenses) ? pkg.licenses.map(one).filter(Boolean) : [];
  return list.length > 1 ? `(${list.join(' OR ')})` : list[0] || '';
}

/**
 * Does an SPDX license expression, such as "MIT", "(MIT OR Apache-2.0)" or "BSD-3-Clause AND MIT", stay on the list? OR: one
 * alternative on the list is enough (the one to use is ours to choose); AND: every part has to be. A part with an exception
 * (WITH) is never accepted, and an expression that does not parse is not accepted.
 */
export function licenseAllowed(expression) {
  const t = String(expression ?? '').match(/\(|\)|[^\s()]+/g) || [];
  let i = 0;
  let bad = false;
  const word = (re) => i < t.length && re.test(t[i]);
  function atom() {
    const tok = t[i++];
    if (tok === '(') {
      const v = or();
      if (t[i++] !== ')') bad = true;
      return v;
    }
    if (!tok || tok === ')' || /^(and|or|with)$/i.test(tok)) {
      bad = true;
      return false;
    }
    if (word(/^with$/i)) {
      i += 2;
      return false;
    }
    return isAllowedId(tok.replace(/\+$/, ''));
  }
  function and() {
    let v = atom();
    while (word(/^and$/i)) {
      i++;
      const r = atom();
      v = v && r;
    }
    return v;
  }
  function or() {
    let v = and();
    while (word(/^or$/i)) {
      i++;
      const r = and();
      v = v || r;
    }
    return v;
  }
  const value = or();
  return !bad && i === t.length && value;
}

/** The SPDX ids an expression names (operators and brackets left out). */
const idsOf = (expression) => (String(expression).match(/[^\s()]+/g) || []).filter((w) => !/^(and|or|with)$/i.test(w)).map((w) => w.replace(/\+$/, ''));

/** Does `text` read as one of the licenses named in `expression` that are on the list? */
export function readsAs(text, expression) {
  const folded = String(text).replace(/\s+/g, ' ').toLowerCase();
  return idsOf(expression).filter(isAllowedId).some((id) => READS_AS[id.toLowerCase()]?.test(folded));
}

const NOTICE_NAME = /^(?:licen[sc]e|copying|unlicen[sc]e|notice)(?:[-_.][\w.-]*)?$/i; // LICENSE, LICENCE.md, LICENSE-MIT, COPYING, NOTICE.txt ...
const CODE_FILE = /\.(?:[cm]?[jt]sx?|json|map|html?|css|wasm|node)$/i; // license.js is code, not a license
const TEXT_EXT = /\.(?:md|markdown|txt|rst)$/i;

/** The license and notice files in a package folder (not its sub-folders), sorted by name: [{ name, text }]. */
function noticeFilesOf(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    if (CODE_FILE.test(name) || !NOTICE_NAME.test(name.replace(TEXT_EXT, ''))) continue;
    const full = path.join(dir, name);
    let isFile = false;
    try {
      isFile = fs.statSync(full).isFile(); // follows a link
    } catch {
      /* a broken link is no file */
    }
    if (isFile) out.push({ name, text: cleanText(fs.readFileSync(full, 'utf8')) });
  }
  return out.sort((a, b) => byText(a.name.toLowerCase(), b.name.toLowerCase()));
}

/** A text as the notices file keeps it: no byte order mark, LF line ends, no blank lines around it. The words are not touched. */
const cleanText = (s) => String(s).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/^\n+/, '').trimEnd();

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

// ───────────────────────────── the notices ─────────────────────────────

/**
 * Looks at every bundled package. Resolves { entries, problems }; an entry is
 *   { name, version, license, dir (absolute), files: [{ name, text }], supplied: { source } | null }
 * sorted by name, and `problems` is a list of sentences (empty when everything is in order).
 */
export function collectNotices({ metafiles, base = process.cwd(), supplied = SUPPLIED, suppliedDir = path.join(HERE, 'license-texts') }) {
  const entries = [];
  const problems = [];
  for (const { dir } of bundledPackages(metafiles, { base })) {
    const where = path.relative(base, dir).split(path.sep).join('/') || dir;
    const pkg = readJson(path.join(dir, 'package.json'));
    if (!pkg || typeof pkg.name !== 'string') {
      problems.push(`${where}: no readable package.json, so its name, version and license are unknown`);
      continue;
    }
    const label = `${pkg.name}@${pkg.version || '?'}`;
    const license = declaredLicense(pkg);
    if (!license) {
      problems.push(`${label}: package.json declares no license`);
      continue;
    }
    if (!licenseAllowed(license)) {
      problems.push(`${label}: the license "${license}" is not one that may ship (allowed: ${Object.keys(LICENSE_FAMILIES).join(', ')})`);
      continue;
    }
    let files = noticeFilesOf(dir);
    let from = null;
    if (!files.length) {
      const extra = supplied[pkg.name];
      if (!extra) {
        problems.push(`${label} (${license}): the package has no LICENSE, LICENCE or COPYING file, and the license text has to travel with its code; keep the text of the package's own repository in tools/license-texts/ and list it in SUPPLIED (tools/notices.mjs), or leave the package out`);
        continue;
      }
      if (String(extra.license).toLowerCase() !== license.toLowerCase()) {
        problems.push(`${label}: the package says "${license}" but the text kept for it in tools/license-texts/ is ${extra.license}; check the license of the repository again`);
        continue;
      }
      let kept = '';
      try {
        kept = cleanText(fs.readFileSync(path.join(suppliedDir, extra.file), 'utf8'));
      } catch {
        problems.push(`${label}: tools/license-texts/${extra.file} cannot be read`);
        continue;
      }
      files = [{ name: extra.file, text: kept }];
      from = { source: extra.source };
    }
    const shortFile = files.find((f) => f.text.length < MIN_TEXT);
    if (shortFile) {
      problems.push(`${label}: ${shortFile.name} is only ${shortFile.text.length} characters long, so it points to a license instead of being its text`);
      continue;
    }
    if (!files.some((f) => readsAs(f.text, license))) {
      problems.push(`${label}: its package.json says "${license}" but ${files.map((f) => f.name).join(', ')} does not read as that license; look at the text by hand`);
      continue;
    }
    entries.push({ name: pkg.name, version: String(pkg.version || ''), license, dir, files, supplied: from });
  }
  entries.sort((a, b) => byText(a.name.toLowerCase(), b.name.toLowerCase()) || byText(a.version, b.version));
  return { entries, problems };
}

/**
 * Looks at every work in `extras` (EXTRAS): its license has to be on the list, each text file has to be there and be a license
 * and not a pointer to one, and one of them has to read as the license the entry names. Resolves { entries, problems };
 * an entry is { name, license, source, note, files: [{ name, text }] }.
 */
export function collectExtras({ extras = EXTRAS, suppliedDir = path.join(HERE, 'license-texts') } = {}) {
  const entries = [];
  const problems = [];
  for (const extra of extras) {
    if (!licenseAllowed(extra.license)) {
      problems.push(`${extra.name}: the license "${extra.license}" is not one that may ship (allowed: ${Object.keys(LICENSE_FAMILIES).join(', ')})`);
      continue;
    }
    const files = [];
    let ok = true;
    for (const file of extra.files) {
      try {
        files.push({ name: file, text: cleanText(fs.readFileSync(path.join(suppliedDir, file), 'utf8')) });
      } catch {
        problems.push(`${extra.name}: tools/license-texts/${file} cannot be read`);
        ok = false;
      }
    }
    if (!ok) continue;
    const shortFile = files.find((f) => f.text.length < MIN_TEXT);
    if (shortFile) {
      problems.push(`${extra.name}: ${shortFile.name} is only ${shortFile.text.length} characters long, so it points to a license instead of being its text`);
      continue;
    }
    if (!files.some((f) => readsAs(f.text, extra.license))) {
      problems.push(`${extra.name}: it is used under "${extra.license}" but ${files.map((f) => f.name).join(', ')} does not read as that license; look at the text by hand`);
      continue;
    }
    entries.push({ name: extra.name, license: extra.license, source: extra.source, note: extra.note, files });
  }
  return { entries, problems };
}

/**
 * The notices file: a heading, the list of packages, then each license text under its package, then (when there are any) the works
 * that are not npm packages with their texts. LF line ends, ends with one.
 */
export function formatNotices(entries, { title = 'Third-party licenses', intro = '', extras = [] } = {}) {
  const rule = '-'.repeat(72);
  const lines = [title, ''];
  if (intro) lines.push(intro.trim(), '');
  lines.push(`${entries.length} ${entries.length === 1 ? 'package' : 'packages'}:`);
  for (const e of entries) lines.push(`  ${e.name} ${e.version}  ${e.license.startsWith('(') ? e.license : `(${e.license})`}`);
  if (extras.length) {
    lines.push('', 'Also used, and not an npm package:');
    for (const x of extras) lines.push(`  ${x.name}  (${x.license})`);
  }
  lines.push('');
  for (const e of entries) {
    lines.push(rule, `${e.name} ${e.version}`, `License: ${e.license}`, rule, '');
    if (e.supplied) lines.push(`(The download of this package carries no license file; this is the LICENSE of its repository, ${e.supplied.source})`, '');
    for (const f of e.files) {
      if (e.files.length > 1) lines.push(`[${f.name}]`, '');
      lines.push(f.text, '');
    }
  }
  for (const x of extras) {
    lines.push(rule, x.name, `License: ${x.license}`, `Source: ${x.source}`, rule, '');
    if (x.note) lines.push(x.note, '');
    for (const f of x.files) {
      if (x.files.length > 1) lines.push(`[${f.name}]`, '');
      lines.push(f.text, '');
    }
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/**
 * The notices file for the packages in the builds' output (and, when `extras` is given, for those works too). Throws NoticesError
 * (all problems at once) instead of writing a file that is not complete. `title` and `intro` are the file's own first words.
 * Resolves { text, entries, extras }: `entries` are the packages, `extras` the other works.
 */
export function buildNotices({ metafiles, base = process.cwd(), title, intro = '', supplied, suppliedDir, extras = [] }) {
  const { entries, problems } = collectNotices({ metafiles, base, ...(supplied ? { supplied } : {}), ...(suppliedDir ? { suppliedDir } : {}) });
  const more = collectExtras({ extras, ...(suppliedDir ? { suppliedDir } : {}) });
  problems.push(...more.problems);
  if (problems.length) throw new NoticesError(problems);
  return { text: formatNotices(entries, { title, intro, extras: more.entries }), entries, extras: more.entries };
}
