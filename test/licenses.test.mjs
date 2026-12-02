// License notices. The program carries other people's code, and every license on the list
// asks for its text to travel with it. esbuild strips legal comments, so the build writes dist/third-party-licenses.txt from the bundle
// itself (tools/notices.mjs) and the installer kit gets THIRD-PARTY-NOTICES.txt for what patch-exe.cjs bundles. These tests prove:
//   - the notices name exactly the packages that have code in the bundle (a hand-made metafile, then the real one, checked against the
//     comments esbuild writes into the generated code), each with name, version, license and its whole license text;
//   - the build fails for a bundled package without a license file, with a license that may not ship, or whose file is another license;
//   - the works that are not npm packages (cavalier_contours, ezdxf) are in the notices with their texts, and ATTRIBUTION.md agrees;
//   - build.mjs itself does that (run in a scratch project), the kit and app.asar hold the files, and the About box's line is true.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import {
  EXTRAS, LICENSE_FAMILIES, NoticesError, SUPPLIED, buildNotices, collectExtras, bundledPackages, collectNotices, declaredLicense, formatNotices, isAllowedId, licenseAllowed, packageOf, readsAs,
} from '../tools/notices.mjs';
import { appBuilds, appNotices, LICENSES_FILE } from '../tools/app-bundle.mjs';
import { bundlePatchExe, checkAsarHolds, KIT_NOTICES } from '../tools/pack-win.mjs';
import { LIBRARIES_LINE, LICENSES_URL, readLicenses, openLicenses } from '../src/app/dialogs/about.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const readText = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const tmpDirs = [];
const scratch = (name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `jdv-${name}-`));
  tmpDirs.push(dir);
  return dir;
};
after(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

// ───────────────────────────── license texts and fixtures ─────────────────────────────

const MIT_TEXT = (who) => `MIT License

Copyright (c) ${who}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
`;
const ISC_TEXT = `ISC License

Copyright (c) 2020 Someone

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES.
`;
const ZERO_BSD_TEXT = `Copyright (c) Someone.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY.
`;
const APACHE_TEXT = `
                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION
   (the rest of the license follows here in the real file)
`;
const BSD2_TEXT = `BSD 2-Clause License

Copyright (c) 2020, Someone. Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are met: 1. Redistributions of source
code must retain the above copyright notice.
`;
const BSD3_TEXT = `${BSD2_TEXT}
3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse
or promote products derived from this software without specific prior written permission.
`;
const ZLIB_TEXT = `Copyright (c) 2020 Someone

This software is provided 'as-is', without any express or implied warranty. In no event will the authors be held liable for any damages arising from the use of this software.
`;
const BOOST_TEXT = `Boost Software License - Version 1.0 - August 17th, 2003

Permission is hereby granted, free of charge, to any person or organization obtaining a copy of the software and accompanying documentation covered by this license.
`;
const UNLICENSE_TEXT = `This is free and unencumbered software released into the public domain.

Anyone is free to copy, modify, publish, use, compile, sell, or distribute this software, either in source code form or as a compiled binary.
`;
const CC0_TEXT = `CC0 1.0 Universal

Statement of Purpose: the laws of most jurisdictions throughout the world automatically confer exclusive Copyright and Related Rights.
`;
const GPL_TEXT = `                    GNU GENERAL PUBLIC LICENSE
                       Version 3, 29 June 2007

 Everyone is permitted to copy and distribute verbatim copies of this license document, but changing it is not allowed.
`;

/** Writes { 'node_modules/a/package.json': '...' | object, ... } under a new scratch folder; resolves the folder. */
function tree(files) {
  const dir = scratch('tree');
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content));
  }
  return dir;
}
/** A metafile as esbuild writes it, with one output that took these input files: { file: bytes in the output }. */
const metafile = (inputs) => ({ inputs: {}, outputs: { 'dist/app.js': { bytes: 1000, inputs: Object.fromEntries(Object.entries(inputs).map(([f, n]) => [f, { bytesInOutput: n }])) }, 'dist/app.js.map': { bytes: 10, inputs: {} } } });
const pkgJson = (name, version, license, extra = {}) => ({ name, version, license, ...extra });

// ───────────────────────────── the pieces ─────────────────────────────

test('packageOf: the folder of the package a file belongs to; the innermost node_modules counts', () => {
  assert.deepEqual(packageOf('node_modules/immer/dist/immer.mjs'), { name: 'immer', dir: 'node_modules/immer' });
  assert.deepEqual(packageOf('node_modules/@cantoo/pdf-lib/cjs/index.js'), { name: '@cantoo/pdf-lib', dir: 'node_modules/@cantoo/pdf-lib' });
  assert.deepEqual(packageOf('node_modules/a/index.js'), { name: 'a', dir: 'node_modules/a' }, 'a file in the package folder itself');
  assert.deepEqual(packageOf('node_modules/a/node_modules/b/lib/x.js'), { name: 'b', dir: 'node_modules/a/node_modules/b' });
  assert.deepEqual(packageOf('..\\other\\node_modules\\c\\x.js'), { name: 'c', dir: '../other/node_modules/c' }, 'Windows separators');
  assert.equal(packageOf('src/core/geom/vec.js'), null, 'our own files are no package');
  assert.equal(packageOf('node_modules/immer'), null, 'a folder is not a file in a package');
  assert.equal(packageOf('node_modules/@cantoo/pdf-lib'), null);
  assert.equal(packageOf('node_modules/.bin/esbuild'), null);
});

test('licenseAllowed: MIT, Apache-2.0, BSD, ISC, Zlib, Boost, Unlicense, CC0 may ship; GPL, AGPL, LGPL and the rest may not', () => {
  for (const ok of ['MIT', 'mit', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'ISC', 'Zlib', 'BSL-1.0', 'Unlicense', 'CC0-1.0']) assert.equal(licenseAllowed(ok), true, ok);
  for (const no of ['GPL-2.0', 'GPL-3.0-or-later', 'GPL-3.0+', 'AGPL-3.0', 'LGPL-2.1', 'LGPL-3.0-only', 'MPL-2.0', 'CC-BY-4.0', 'CC-BY-SA-4.0', 'UNLICENSED', 'SEE LICENSE IN LICENSE.md', 'Proprietary', '']) assert.equal(licenseAllowed(no), false, no);
  assert.equal(licenseAllowed('(MIT OR Apache-2.0)'), true, 'either will do');
  assert.equal(licenseAllowed('(GPL-3.0 OR MIT)'), true, 'one allowed alternative is enough: we choose it');
  assert.equal(licenseAllowed('(GPL-3.0 OR LGPL-2.1)'), false);
  assert.equal(licenseAllowed('MIT AND BSD-3-Clause'), true);
  assert.equal(licenseAllowed('MIT AND GPL-3.0'), false, 'AND needs every part');
  assert.equal(licenseAllowed('(MIT AND GPL-3.0) OR ISC'), true);
  assert.equal(licenseAllowed('Apache-2.0 WITH LLVM-exception'), false, 'an exception is not on the list');
  for (const broken of ['MIT OR', '(MIT', 'MIT)', 'OR MIT', 'MIT MIT', 'AND']) assert.equal(licenseAllowed(broken), false, `"${broken}" does not parse`);
  assert.equal(isAllowedId('BSD-3-Clause') && isAllowedId('bsl-1.0') && !isAllowedId('GPL-3.0'), true);
});

test('LICENSE_FAMILIES are exactly the families the license policy in ATTRIBUTION.md names', () => {
  const rule = /\*\*Licences\.\*\*\s+What ships may only use (.*?) code\./.exec(readText('ATTRIBUTION.md').replace(/\s+/g, ' '));
  assert.ok(rule, 'ATTRIBUTION.md has the words "What ships may only use ... code."');
  const named = rule[1].replace(/\s*\([^)]*\)/g, '').split(/,\s*|\s+or\s+/).map((s) => s.trim()).filter(Boolean);
  assert.deepEqual([...named].sort(), Object.keys(LICENSE_FAMILIES).sort(), `the policy says: ${rule[1]}`);
  assert.ok(LICENSE_FAMILIES.BSD.includes('0BSD'), '0BSD (tslib) is counted in the BSD family');
  assert.ok(!Object.values(LICENSE_FAMILIES).flat().some((id) => /gpl|mpl/i.test(id)), 'no GPL, AGPL, LGPL or MPL id is on the list');
});

test('declaredLicense reads the string, the { type } form and the old licenses list', () => {
  assert.equal(declaredLicense({ license: 'MIT' }), 'MIT');
  assert.equal(declaredLicense({ license: { type: 'ISC', url: 'x' } }), 'ISC');
  assert.equal(declaredLicense({ licenses: [{ type: 'MIT' }] }), 'MIT');
  assert.equal(declaredLicense({ licenses: [{ type: 'MIT' }, { type: 'Apache-2.0' }] }), '(MIT OR Apache-2.0)');
  assert.equal(declaredLicense({ name: 'x' }), '');
  assert.equal(declaredLicense(null), '');
});

test('readsAs: each license text reads as its own license, and a GPL text reads as none of the licenses on the list', () => {
  const texts = { MIT: MIT_TEXT('2020 Someone'), ISC: ISC_TEXT, '0BSD': ZERO_BSD_TEXT, 'Apache-2.0': APACHE_TEXT, 'BSD-2-Clause': BSD2_TEXT, 'BSD-3-Clause': BSD3_TEXT, Zlib: ZLIB_TEXT, 'BSL-1.0': BOOST_TEXT, Unlicense: UNLICENSE_TEXT, 'CC0-1.0': CC0_TEXT };
  for (const [id, text] of Object.entries(texts)) assert.equal(readsAs(text, id), true, `${id} reads as ${id}`);
  assert.equal(readsAs(MIT_TEXT('x').replace(/\n/g, '\r\n').replace(/ /g, '  '), 'MIT'), true, 'line ends and spacing do not matter');
  assert.equal(readsAs(ISC_TEXT, '0BSD'), false, 'ISC asks for the notice to stay, so it is not 0BSD');
  assert.equal(readsAs(ZERO_BSD_TEXT, 'ISC'), false);
  assert.equal(readsAs(BSD2_TEXT, 'BSD-3-Clause'), false, 'no third clause');
  assert.equal(readsAs(MIT_TEXT('x'), 'ISC'), false);
  assert.equal(readsAs(MIT_TEXT('x'), '(GPL-3.0 OR MIT)'), true, 'the allowed alternative is the one that counts');
  for (const id of Object.keys(texts)) assert.equal(readsAs(GPL_TEXT, id), false, `GPL does not read as ${id}`);
  assert.equal(readsAs(GPL_TEXT, 'GPL-3.0'), false, 'a license that is not on the list never passes');
});

// ───────────────────────────── which packages, and what each one says ─────────────────────────────

test('bundledPackages: exactly the packages that put code into the output', () => {
  const base = scratch('base');
  const mf = metafile({
    'src/main.js': 500,
    'node_modules/immer/dist/immer.mjs': 120,
    'node_modules/immer/dist/other.mjs': 30,
    'node_modules/@cantoo/pdf-lib/cjs/a.js': 900,
    'node_modules/@cantoo/pdf-lib/cjs/b.js': 1,
    'node_modules/shaken/index.js': 0, // loaded, but every byte of it was dropped: it is not in the bundle
    'node_modules/shaken/util.js': 0,
    'node_modules/outer/node_modules/inner/index.js': 40,
  });
  const found = bundledPackages(mf, { base });
  assert.deepEqual(found.map((p) => p.name), ['@cantoo/pdf-lib', 'immer', 'inner'], 'one entry for each package, the tree-shaken one not at all');
  assert.deepEqual(found.map((p) => p.dir), [path.join(base, 'node_modules/@cantoo/pdf-lib'), path.join(base, 'node_modules/immer'), path.join(base, 'node_modules/outer/node_modules/inner')]);
  // two builds (script and styles): the packages of both count
  const css = { inputs: {}, outputs: { 'dist/app.css': { bytes: 5, inputs: { 'node_modules/normalizer/index.css': { bytesInOutput: 5 } } } } };
  assert.deepEqual(bundledPackages([mf, css], { base }).map((p) => p.name).sort(), ['@cantoo/pdf-lib', 'immer', 'inner', 'normalizer']);
  assert.deepEqual(bundledPackages({ inputs: {}, outputs: {} }, { base }), []);
  assert.deepEqual(bundledPackages(undefined, { base }), []);
  // two versions of one package are two entries
  const two = metafile({ 'node_modules/dup/index.js': 1, 'node_modules/x/node_modules/dup/index.js': 1 });
  assert.equal(bundledPackages(two, { base }).length, 2);
});

test('collectNotices: name, version, license and the whole text of every bundled package, in order', () => {
  const base = tree({
    'node_modules/zeta/package.json': pkgJson('zeta', '1.2.3', 'MIT'),
    'node_modules/zeta/LICENSE': MIT_TEXT('2021 Zeta Author'),
    'node_modules/@scope/alpha/package.json': pkgJson('@scope/alpha', '4.0.0', 'Apache-2.0'),
    'node_modules/@scope/alpha/LICENSE.md': APACHE_TEXT,
    'node_modules/@scope/alpha/NOTICE': 'Alpha\nCopyright 2020 The Alpha Authors, kept because the Apache license asks for it. Nothing more here.',
    'node_modules/@scope/alpha/license.js': 'module.exports = "this is code, not a license file";',
    'node_modules/mid/package.json': pkgJson('mid', '0.0.1', '(MIT OR Apache-2.0)'),
    'node_modules/mid/LICENCE.txt': `\uFEFF\r\n\r\n${MIT_TEXT('2022 Mid').replace(/\n/g, '\r\n')}`,
    'node_modules/old/package.json': { name: 'old', version: '2.0.0', licenses: [{ type: 'ISC', url: 'x' }] },
    'node_modules/old/COPYING': ISC_TEXT,
    'node_modules/tiny/package.json': pkgJson('tiny', '9.9.9', '0BSD'),
    'node_modules/tiny/LICENSE-0BSD': ZERO_BSD_TEXT,
    'node_modules/unused/package.json': pkgJson('unused', '1.0.0', 'GPL-3.0'), // not in the bundle, so no concern of ours
  });
  const mf = metafile({
    'node_modules/zeta/a.js': 10, 'node_modules/@scope/alpha/a.js': 10, 'node_modules/mid/a.js': 10, 'node_modules/old/a.js': 10, 'node_modules/tiny/a.js': 10, 'node_modules/unused/a.js': 0, 'src/x.js': 10,
  });
  const { entries, problems } = collectNotices({ metafiles: mf, base });
  assert.deepEqual(problems, []);
  assert.deepEqual(entries.map((e) => `${e.name} ${e.version} ${e.license}`), ['@scope/alpha 4.0.0 Apache-2.0', 'mid 0.0.1 (MIT OR Apache-2.0)', 'old 2.0.0 ISC', 'tiny 9.9.9 0BSD', 'zeta 1.2.3 MIT']);
  const alpha = entries[0];
  assert.deepEqual(alpha.files.map((f) => f.name), ['LICENSE.md', 'NOTICE'], 'the license and the NOTICE file, not the code file named license.js');
  assert.ok(alpha.files[0].text.includes('Apache License') && alpha.files[1].text.includes('The Alpha Authors'));
  const mid = entries[1];
  assert.equal(mid.files[0].text.startsWith('MIT License\n\nCopyright (c) 2022 Mid'), true, 'no byte order mark, LF line ends, no blank lines in front');
  assert.ok(!mid.files[0].text.includes('\r'));
  assert.deepEqual(entries.map((e) => e.supplied), [null, null, null, null, null]);
  for (const e of entries) assert.ok(e.files.length && e.files.every((f) => f.text.length > 100), `${e.name} has its text`);

  const text = formatNotices(entries, { title: 'Title line', intro: 'An intro.' });
  assert.ok(text.startsWith('Title line\n\nAn intro.\n\n5 packages:\n  @scope/alpha 4.0.0  (Apache-2.0)\n  mid 0.0.1  (MIT OR Apache-2.0)\n'));
  for (const e of entries) {
    assert.ok(text.includes(`${e.name} ${e.version}\nLicense: ${e.license}\n`), `${e.name}: its heading`);
    for (const f of e.files) assert.ok(text.includes(f.text), `${e.name}: the whole text of ${f.name}`);
  }
  assert.ok(text.includes('[LICENSE.md]') && text.includes('[NOTICE]'), 'a package with two files names them');
  assert.ok(!text.includes('[LICENSE]'), 'a package with one file does not');
  assert.ok(text.endsWith('\n') && !text.endsWith('\n\n') && !text.includes('\r'));
  assert.equal(formatNotices(entries, { title: 'T', intro: 'I' }), formatNotices(entries, { title: 'T', intro: 'I' }), 'the same input gives the same file');
  assert.match(formatNotices(entries.slice(0, 1), { title: 'T' }), /^T\n\n1 package:\n/);
});

test('collectNotices: a package with no license file, a license that may not ship or a file that is another license is a problem, and all are named together', () => {
  const base = tree({
    'node_modules/nofile/package.json': pkgJson('nofile', '1.0.0', 'MIT'),
    'node_modules/nofile/README.md': 'the license is MIT, see the website',
    'node_modules/gpl/package.json': pkgJson('gpl', '2.0.0', 'GPL-3.0'),
    'node_modules/gpl/LICENSE': GPL_TEXT,
    'node_modules/lgpl/package.json': pkgJson('lgpl', '2.1.0', 'LGPL-2.1-or-later'),
    'node_modules/lgpl/COPYING.LESSER': GPL_TEXT,
    'node_modules/liar/package.json': pkgJson('liar', '3.0.0', 'MIT'),
    'node_modules/liar/LICENSE': GPL_TEXT, // package.json says MIT, the file says GPL
    'node_modules/pointer/package.json': pkgJson('pointer', '3.1.0', 'MIT'),
    'node_modules/pointer/LICENSE': 'MIT - see https://example.com/license',
    'node_modules/silent/package.json': { name: 'silent', version: '1.0.0' },
    'node_modules/silent/LICENSE': MIT_TEXT('x'),
    'node_modules/broken/package.json': '{ not json',
    'node_modules/fine/package.json': pkgJson('fine', '1.0.0', 'MIT'),
    'node_modules/fine/LICENSE': MIT_TEXT('2020 Fine'),
  });
  const mf = metafile(Object.fromEntries(['nofile', 'gpl', 'lgpl', 'liar', 'pointer', 'silent', 'broken', 'fine'].map((n) => [`node_modules/${n}/index.js`, 5])));
  const { entries, problems } = collectNotices({ metafiles: mf, base });
  assert.deepEqual(entries.map((e) => e.name), ['fine'], 'only the package in order is listed');
  assert.equal(problems.length, 7, problems.join('\n'));
  const about = (name) => problems.filter((p) => p.includes(name));
  assert.match(about('nofile@1.0.0')[0], /no LICENSE, LICENCE or COPYING file/);
  assert.match(about('gpl@2.0.0')[0], /the license "GPL-3\.0" is not one that may ship \(allowed: MIT, Apache-2\.0, BSD, ISC, Zlib, Boost, Unlicense, CC0\)/);
  assert.match(about('lgpl@2.1.0')[0], /LGPL-2\.1-or-later/);
  assert.match(about('liar@3.0.0')[0], /says "MIT" but LICENSE does not read as that license/);
  assert.match(about('pointer@3.1.0')[0], /only \d+ characters long/);
  assert.match(about('silent@1.0.0')[0], /declares no license/);
  assert.match(about('node_modules/broken')[0], /no readable package\.json/);

  assert.throws(() => buildNotices({ metafiles: mf, base, title: 'T' }), (err) => {
    assert.ok(err instanceof NoticesError && err instanceof Error);
    assert.equal(err.problems.length, 7, 'every problem at once, not one at a time');
    assert.match(err.message, /7 license problems:\n {2}/);
    return true;
  });
  const one = metafile({ 'node_modules/gpl/index.js': 5 });
  assert.throws(() => buildNotices({ metafiles: one, base, title: 'T' }), /A license problem:\n {2}gpl@2\.0\.0/);
});

test('a package whose download has no license file uses the text kept for it - only while it has none, and only for the license it declares', () => {
  const kept = tree({ 'kept.LICENSE': MIT_TEXT('2026 The Repository') });
  const supplied = { bare: { license: 'MIT', file: 'kept.LICENSE', source: 'https://example.com/bare' } };
  const base = tree({
    'node_modules/bare/package.json': pkgJson('bare', '1.0.0', 'MIT'),
    'node_modules/own/package.json': pkgJson('own', '1.0.0', 'MIT'),
    'node_modules/own/LICENSE': MIT_TEXT('2020 Own File'),
  });
  const mf = metafile({ 'node_modules/bare/a.js': 1 });
  let r = collectNotices({ metafiles: mf, base, supplied, suppliedDir: kept });
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.entries[0].supplied, { source: 'https://example.com/bare' });
  assert.ok(r.entries[0].files[0].text.includes('2026 The Repository'));
  const text = formatNotices(r.entries, { title: 'T' });
  assert.ok(text.includes('(The download of this package carries no license file; this is the LICENSE of its repository, https://example.com/bare)'), 'the notices say where the text is from');
  // the package ships its own file: that one is used
  r = collectNotices({ metafiles: metafile({ 'node_modules/own/a.js': 1 }), base, supplied: { own: { license: 'MIT', file: 'kept.LICENSE', source: 's' } }, suppliedDir: kept });
  assert.equal(r.entries[0].supplied, null);
  assert.ok(r.entries[0].files[0].text.includes('2020 Own File'));
  // the package now says another license: the kept text no longer applies
  fs.writeFileSync(path.join(base, 'node_modules/bare/package.json'), JSON.stringify(pkgJson('bare', '2.0.0', 'ISC')));
  r = collectNotices({ metafiles: mf, base, supplied, suppliedDir: kept });
  assert.equal(r.entries.length, 0);
  assert.match(r.problems[0], /says "ISC" but the text kept for it .* is MIT/);
  // a kept text that is gone
  fs.writeFileSync(path.join(base, 'node_modules/bare/package.json'), JSON.stringify(pkgJson('bare', '1.0.0', 'MIT')));
  r = collectNotices({ metafiles: mf, base, supplied: { bare: { ...supplied.bare, file: 'gone.LICENSE' } }, suppliedDir: kept });
  assert.match(r.problems[0], /tools\/license-texts\/gone\.LICENSE cannot be read/);
  // the real list: the one package known to ship without a file, whose kept text is the MIT license of its repository
  assert.deepEqual(Object.keys(SUPPLIED), ['@nodable/entities']);
  const real = fs.readFileSync(path.join(ROOT, 'tools/license-texts', SUPPLIED['@nodable/entities'].file), 'utf8');
  assert.ok(readsAs(real, 'MIT') && real.length > 500 && /^MIT License\s+Copyright \(c\) 2026 Nodable/.test(real));
  assert.ok(!fs.readdirSync(path.join(ROOT, 'node_modules/@nodable/entities')).some((f) => /^(licen[sc]e|copying)/i.test(f)), 'the download still has no license file; when it gets one, drop the kept text');
});

// ───────────────────────────── the real bundle ─────────────────────────────

/** The packages esbuild's own comments name in the generated code ("// node_modules/immer/dist/immer.mjs" above each module): a second opinion on the metafile. */
function packagesInCode(js) {
  const names = new Set();
  for (const m of js.matchAll(/^\/\/ (\S*node_modules\/\S+)$/gm)) {
    const rest = m[1].slice(m[1].lastIndexOf('node_modules/') + 'node_modules/'.length).split('/');
    names.add(rest[0].startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0]);
  }
  return [...names].sort();
}

let appBuild; // built once for the tests below
async function builtApp() {
  appBuild ??= await Promise.all(appBuilds({ root: ROOT, release: false }).map((b) => esbuild.build({ ...b, write: false, logLevel: 'silent' })));
  return appBuild;
}

test('the real bundle: the notices list exactly the packages that are in dist/app.js, each with its license text', async () => {
  const results = await builtApp();
  const { text, entries } = appNotices(results.map((r) => r.metafile), ROOT);
  const js = results[0].outputFiles.find((f) => f.path.endsWith('app.js')).text;
  assert.deepEqual(entries.map((e) => e.name).sort(), packagesInCode(js), 'the packages esbuild put into the code are the packages in the notices');
  assert.ok(entries.length >= 10, `${entries.length} packages`);
  assert.ok(!entries.some((e) => e.name === 'fast-xml-builder'), 'a package that was loaded but dropped whole is not in the bundle, so it is not listed');
  for (const e of entries) {
    assert.ok(e.version && e.license && licenseAllowed(e.license), `${e.name} ${e.version} ${e.license}`);
    assert.ok(e.files.length >= 1 && e.files.every((f) => f.text.length > 100), `${e.name}: the license text is there`);
    assert.ok(text.includes(`${e.name} ${e.version}\nLicense: ${e.license}\n`), `${e.name}: it is in the file`);
    for (const f of e.files) assert.ok(text.includes(f.text), `${e.name}: the whole of ${f.name} is in the file`);
    assert.ok(readsAs(e.files.map((f) => f.text).join('\n'), e.license), `${e.name}'s text reads as ${e.license}`);
  }
  // the packages the program asks for in package.json are all in it
  const direct = Object.keys(JSON.parse(readText('package.json')).dependencies);
  for (const dep of direct) assert.ok(entries.some((e) => e.name === dep), `${dep} (package.json dependencies) is in the notices`);
  // who needs a kept text: only the packages whose download has none
  assert.deepEqual(entries.filter((e) => e.supplied).map((e) => e.name), ['@nodable/entities']);
  assert.match(text, /^AlmostVector: open-source licenses\n\nAlmostVector is built with the open-source packages listed below/);
  assert.ok(text.includes(`${entries.length} packages:`));
});

test('the real bundle: a release (minified) build holds the same packages as the dev build', async () => {
  const dev = appNotices((await builtApp()).map((r) => r.metafile), ROOT);
  const min = await Promise.all(appBuilds({ root: ROOT, release: true }).map((b) => esbuild.build({ ...b, write: false, logLevel: 'silent' })));
  assert.equal(appNotices(min.map((r) => r.metafile), ROOT).text, dev.text, 'one file for both builds');
});

test('the About line points to the full list: it names no license and no short list of libraries, and says where the list is', async () => {
  const { entries } = appNotices((await builtApp()).map((r) => r.metafile), ROOT);
  assert.match(LIBRARIES_LINE, /Open-Source Licenses/, 'it names the button that opens the list');
  assert.ok(!/\bMIT\b|\bApache\b|\bBSD\b|\bISC\b/.test(LIBRARIES_LINE), 'it does not claim one license for everything');
  assert.ok(!/^Uses /.test(LIBRARIES_LINE), 'it is not a list of some of the libraries');
  assert.ok(entries.length > 4 && new Set(entries.map((e) => e.license)).size >= 2, 'the real list has many packages and more than one license, so one named license would be false');
  const about = readText('src/app/dialogs/about.js');
  assert.ok(about.includes("}, 'Open-Source Licenses');"), 'the About box has the button the line names');
  assert.equal(LICENSES_URL, LICENSES_FILE, 'the page asks for the file the build writes');
});

test('the works that are not npm packages (EXTRAS) are in the notices with their license texts, and ATTRIBUTION.md names the same works', async () => {
  assert.deepEqual(EXTRAS.map((x) => x.name), ['cavalier_contours', 'ezdxf']);
  const { entries, problems } = collectExtras({});
  assert.deepEqual(problems, []);
  assert.equal(entries.length, 2);
  const results = await builtApp();
  const { text, extras } = appNotices(results.map((r) => r.metafile), ROOT);
  assert.deepEqual(extras.map((x) => x.name), ['cavalier_contours', 'ezdxf']);
  const cavalier = extras[0];
  assert.equal(cavalier.license, 'MIT OR Apache-2.0');
  assert.deepEqual(cavalier.files.map((f) => f.name), ['cavalier_contours.LICENSE-MIT', 'apache-2.0.LICENSE']);
  assert.ok(readsAs(cavalier.files[0].text, 'MIT') && readsAs(cavalier.files[1].text, 'Apache-2.0'), 'the MIT text and the whole Apache text');
  assert.match(text, /Also used, and not an npm package:\n {2}cavalier_contours {2}\(MIT OR Apache-2\.0\)\n {2}ezdxf {2}\(MIT\)\n/);
  for (const x of extras) {
    assert.ok(text.includes(`${x.name}\nLicense: ${x.license}\nSource: ${x.source}\n`), `${x.name}: its heading`);
    for (const f of x.files) assert.ok(text.includes(f.text), `${x.name}: the whole of ${f.name}`);
  }
  assert.match(extras[1].files[0].text, /Copyright \(c\) 2020 Manfred Moitzi/);
  // ATTRIBUTION.md says the same: each work, its license, and where its text is kept
  const attribution = readText('ATTRIBUTION.md');
  assert.ok(/## Works used that are not npm packages/.test(attribution));
  for (const x of EXTRAS) {
    const row = attribution.split('\n').find((l) => l.startsWith('| ') && l.includes(x.name));
    assert.ok(row, `ATTRIBUTION.md has a row for ${x.name}`);
    assert.ok(row.includes(x.license), `${x.name}: the row says ${x.license}`);
    for (const f of x.files) assert.ok(row.includes(`tools/license-texts/${f}`), `${x.name}: the row names tools/license-texts/${f}`);
  }
  // a text that is missing, a pointer instead of a license, a license that may not ship, and a text that is another license
  const kept = tree({ 'ok.LICENSE': MIT_TEXT('2020 A'), 'short.LICENSE': 'MIT', 'gpl.LICENSE': GPL_TEXT });
  const one = (extra) => collectExtras({ extras: [{ name: 'x', source: 's', note: '', ...extra }], suppliedDir: kept });
  assert.deepEqual(one({ license: 'MIT', files: ['ok.LICENSE'] }).problems, []);
  assert.match(one({ license: 'MIT', files: ['gone.LICENSE'] }).problems[0], /gone\.LICENSE cannot be read/);
  assert.match(one({ license: 'MIT', files: ['short.LICENSE'] }).problems[0], /only 3 characters long/);
  assert.match(one({ license: 'GPL-3.0', files: ['gpl.LICENSE'] }).problems[0], /is not one that may ship/);
  assert.match(one({ license: 'MIT', files: ['gpl.LICENSE'] }).problems[0], /does not read as that license/);
  assert.throws(() => buildNotices({ metafiles: metafile({}), base: scratch('empty'), title: 'T', extras: [{ name: 'x', license: 'MIT', source: 's', files: ['nope.LICENSE'] }] }), NoticesError);
});

test('the repository carries its own license: MIT OR Apache-2.0 for AlmostWorks, a NOTICE, the trademark note, and package.json says so', () => {
  const pkg = JSON.parse(readText('package.json'));
  assert.equal(pkg.license, 'MIT OR Apache-2.0');
  assert.equal(pkg.private, true, 'the package is never published to npm');
  const mit = readText('LICENSE-MIT');
  assert.ok(mit.startsWith('MIT License\n\nCopyright (c) 2026 AlmostWorks\n') && readsAs(mit, 'MIT'));
  const apache = readText('LICENSE-APACHE');
  assert.ok(readsAs(apache, 'Apache-2.0') && apache.includes('END OF TERMS AND CONDITIONS') && apache.includes('APPENDIX: How to apply the Apache License'));
  assert.equal(apache.trim(), readText('tools/license-texts/apache-2.0.LICENSE').trim(), 'the copy used in the notices is the same text');
  const notice = readText('NOTICE');
  assert.ok(notice.startsWith('AlmostVector\nCopyright (c) 2026 AlmostWorks\n'));
  for (const x of EXTRAS) assert.ok(notice.includes(x.name) && notice.includes(x.source), `NOTICE names ${x.name}`);
  const trademarks = readText('TRADEMARKS.md');
  for (const name of ['AlmostCAD', 'AlmostPDF', 'AlmostVector']) assert.ok(trademarks.includes(`**${name}**`), `TRADEMARKS.md reserves ${name}`);
  assert.match(trademarks, /All rights reserved by AlmostWorks/);
  const readme = readText('README.md');
  assert.match(readme, /^## License$/m);
  assert.match(readme, /MIT OR Apache-2\.0/);
  assert.match(readme, /not covered/i);
  assert.match(readme, /TRADEMARKS\.md/);
});

test('dist/third-party-licenses.txt is what the build writes now (when dist/ has been built)', async (t) => {
  const file = path.join(ROOT, 'dist', LICENSES_FILE);
  if (!fs.existsSync(file)) return t.skip('dist/ is not built');
  const { text } = appNotices((await builtApp()).map((r) => r.metafile), ROOT);
  assert.equal(fs.readFileSync(file, 'utf8'), text, 'run "node build.mjs": the file in dist/ is out of date');
});

// ───────────────────────────── build.mjs itself ─────────────────────────────

/** A scratch project: the real build.mjs and tools/, one source file that uses `fakelib`, and a node_modules with fakelib and the real esbuild. */
function scratchProject(fake) {
  const dir = scratch('proj');
  fs.copyFileSync(path.join(ROOT, 'build.mjs'), path.join(dir, 'build.mjs'));
  fs.cpSync(path.join(ROOT, 'tools'), path.join(dir, 'tools'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src/styles'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src/main.js'), "import { answer } from 'fakelib';\nconsole.log(answer);\n");
  fs.writeFileSync(path.join(dir, 'src/index.html'), '<!doctype html><title>x</title>');
  for (const css of ['app.css', 'jdvector.css']) fs.writeFileSync(path.join(dir, 'src/styles', css), '.x { color: red; }\n');
  fs.mkdirSync(path.join(dir, 'node_modules/fakelib'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules/fakelib/index.js'), 'export const answer = 42;\n');
  fs.writeFileSync(path.join(dir, 'node_modules/fakelib/package.json'), JSON.stringify({ name: 'fakelib', version: '1.0.0', type: 'module', main: 'index.js', ...fake.pkg }));
  if (fake.license) fs.writeFileSync(path.join(dir, 'node_modules/fakelib/LICENSE'), fake.license);
  fs.symlinkSync(path.join(ROOT, 'node_modules/esbuild'), path.join(dir, 'node_modules/esbuild'), 'dir');
  return dir;
}
const runBuild = (dir) => spawnSync(process.execPath, [path.join(dir, 'build.mjs')], { cwd: dir, encoding: 'utf8', timeout: 60000 });

test('build.mjs writes dist/third-party-licenses.txt, and stops with exit 1 when a bundled package has no license file or a license that may not ship', () => {
  const dir = scratchProject({ pkg: { license: 'MIT' }, license: MIT_TEXT('2020 Fake Author') });
  let r = runBuild(dir);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const written = fs.readFileSync(path.join(dir, 'dist', LICENSES_FILE), 'utf8');
  assert.match(written, /1 package:\n {2}fakelib 1\.0\.0 {2}\(MIT\)\n/);
  assert.ok(written.includes('Copyright (c) 2020 Fake Author') && written.includes('Permission is hereby granted'));
  assert.match(r.stdout, /wrote dist\/third-party-licenses\.txt: 1 package \(fakelib 1\.0\.0\)/);
  assert.ok(fs.existsSync(path.join(dir, 'dist/app.js')) && fs.existsSync(path.join(dir, 'dist/index.html')));

  fs.rmSync(path.join(dir, 'node_modules/fakelib/LICENSE'));
  r = runBuild(dir);
  assert.equal(r.status, 1, 'no license file: the build fails');
  assert.match(r.stderr, /The license check failed, so this build cannot be shipped:\n {2}fakelib@1\.0\.0 \(MIT\): the package has no LICENSE, LICENCE or COPYING file/);
  assert.ok(!fs.existsSync(path.join(dir, 'dist', LICENSES_FILE)), 'and the notices of the earlier build are not left behind');

  fs.writeFileSync(path.join(dir, 'node_modules/fakelib/LICENSE'), GPL_TEXT);
  fs.writeFileSync(path.join(dir, 'node_modules/fakelib/package.json'), JSON.stringify({ name: 'fakelib', version: '1.0.0', type: 'module', main: 'index.js', license: 'GPL-3.0-only' }));
  r = runBuild(dir);
  assert.equal(r.status, 1, 'GPL: the build fails');
  assert.match(r.stderr, /fakelib@1\.0\.0: the license "GPL-3\.0-only" is not one that may ship/);

  fs.writeFileSync(path.join(dir, 'node_modules/fakelib/package.json'), JSON.stringify({ name: 'fakelib', version: '1.0.0', type: 'module', main: 'index.js', license: 'MIT' }));
  r = runBuild(dir);
  assert.equal(r.status, 1, 'MIT in package.json, GPL in the file: the build fails');
  assert.match(r.stderr, /says "MIT" but LICENSE does not read as that license/);

  fs.writeFileSync(path.join(dir, 'node_modules/fakelib/LICENSE'), MIT_TEXT('2020 Fixed'));
  r = runBuild(dir);
  assert.equal(r.status, 0, 'and it builds again once the package is in order');
});

test('build.mjs leaves a package that is loaded but has no code in the bundle out of the notices', () => {
  const dir = scratchProject({ pkg: { license: 'MIT', sideEffects: false }, license: MIT_TEXT('2020 Fake Author') });
  // a second package that a module of ours re-exports from and nobody uses, and that has no license file at all
  fs.mkdirSync(path.join(dir, 'node_modules/unusedlib'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules/unusedlib/index.js'), 'export const never = 1;\n');
  fs.writeFileSync(path.join(dir, 'node_modules/unusedlib/package.json'), JSON.stringify({ name: 'unusedlib', version: '1.0.0', type: 'module', main: 'index.js', sideEffects: false }));
  fs.writeFileSync(path.join(dir, 'src/mid.js'), "export { never } from 'unusedlib';\n");
  fs.writeFileSync(path.join(dir, 'src/main.js'), "import { answer } from 'fakelib';\nimport './mid.js';\nconsole.log(answer);\n");
  const r = runBuild(dir);
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.ok(!fs.readFileSync(path.join(dir, 'dist', LICENSES_FILE), 'utf8').includes('unusedlib'), 'unusedlib has no code in dist/app.js');
});

// ───────────────────────────── the kit, app.asar, the About box ─────────────────────────────

test('the installer kit: THIRD-PARTY-NOTICES.txt names exactly what patch-exe.cjs bundles (resedit, pe-library), with their license texts', async () => {
  const kit = scratch('kit');
  const entries = await bundlePatchExe(ROOT, kit);
  assert.deepEqual(entries.map((e) => e.name), ['pe-library', 'resedit']);
  assert.ok(fs.existsSync(path.join(kit, 'patch-exe.cjs')) && KIT_NOTICES === 'THIRD-PARTY-NOTICES.txt');
  const text = fs.readFileSync(path.join(kit, KIT_NOTICES), 'utf8');
  assert.match(text, /^AlmostVector installer kit: third-party notices\n\npatch-exe\.cjs, /);
  assert.match(text, /2 packages:\n {2}pe-library \d+\.\d+\.\d+ {2}\(MIT\)\n {2}resedit \d+\.\d+\.\d+ {2}\(MIT\)\n/);
  for (const e of entries) {
    assert.ok(e.version && e.license === 'MIT');
    assert.ok(text.includes(fs.readFileSync(path.join(ROOT, 'node_modules', e.name, 'LICENSE'), 'utf8').trim()), `${e.name}: its LICENSE, whole`);
  }
  // the code in patch-exe.cjs is those two packages and ours: the bundle names no other package
  const js = fs.readFileSync(path.join(kit, 'patch-exe.cjs'), 'utf8');
  assert.deepEqual(packagesInCode(js), ['pe-library', 'resedit']);
  // the packer puts the file in the kit through bundlePatchExe
  const packSrc = readText('tools/pack-win.mjs');
  assert.match(packSrc, /await bundlePatchExe\(ROOT, kit\)/);
  assert.match(packSrc, /dist\/\$\{LICENSES_FILE\}/, 'the packer needs dist/third-party-licenses.txt');
  assert.match(packSrc, /checkAsarHolds\(asar, `dist\/\$\{LICENSES_FILE\}`/, 'and checks app.asar for it');
});

test('checkAsarHolds: app.asar must hold dist/third-party-licenses.txt with the bytes that were built', async () => {
  const asar = await import('@electron/asar');
  const src = tree({ 'package.json': '{"name":"x"}', 'dist/index.html': '<!doctype html>', [`dist/${LICENSES_FILE}`]: 'AlmostVector: open-source licenses\n\nthe text\n' });
  const archive = path.join(scratch('asar'), 'app.asar');
  await asar.createPackage(src, archive);
  const built = path.join(src, 'dist', LICENSES_FILE);
  await checkAsarHolds(archive, `dist/${LICENSES_FILE}`, built); // resolves
  await assert.rejects(checkAsarHolds(archive, 'dist/missing.txt', built), /app\.asar does not hold dist\/missing\.txt/);
  const other = path.join(scratch('other'), 'licenses.txt');
  fs.writeFileSync(other, 'a different file');
  await assert.rejects(checkAsarHolds(archive, `dist/${LICENSES_FILE}`, other), /is not the file that was built/);
  const noFile = tree({ 'package.json': '{"name":"x"}', 'dist/index.html': '<!doctype html>' });
  const archive2 = path.join(scratch('asar2'), 'app.asar');
  await asar.createPackage(noFile, archive2);
  await assert.rejects(checkAsarHolds(archive2, `dist/${LICENSES_FILE}`, built), /does not hold/, 'an asar made without the file fails the check');
});

test('readLicenses and openLicenses: the page asks for the file next to it; a missing file is said in words, not shown as an empty box', async () => {
  const realFetch = globalThis.fetch;
  const asked = [];
  try {
    globalThis.fetch = async (url) => {
      asked.push(url);
      return { ok: true, text: async () => '\n  AlmostVector: open-source licenses\n\nimmer 1.0.0\n \n' };
    };
    assert.equal(await readLicenses(), 'AlmostVector: open-source licenses\n\nimmer 1.0.0', 'trimmed');
    assert.deepEqual(asked, ['third-party-licenses.txt'], 'a relative address: the file sits next to index.html');
    globalThis.fetch = async () => ({ ok: false, status: 404, text: async () => 'not found' });
    assert.equal(await readLicenses(), '');
    globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
    assert.equal(await readLicenses(), '');
    globalThis.fetch = async () => ({ ok: true, text: async () => '   \n ' });
    const toasts = [];
    const app = { toast: (text, kind) => toasts.push([text, kind]) };
    assert.equal(await openLicenses(app), false);
    assert.deepEqual(toasts, [['The license list could not be read', 'error']], 'an error message with no final stop');
  } finally {
    globalThis.fetch = realFetch;
  }
});
