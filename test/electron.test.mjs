// The desktop shell and what ships it, tested without starting Electron:
//   electron/main.cjs   the pure helpers it exports for Node (resolveAppPath, pickOpenPaths, autosave names, ...)
//   electron/preload.cjs run against a stub of Electron: window.jdvectorHost, its channels, its error and queue handling
//   src/host.js         the browser fallback (stubbed localStorage / navigator) and the filters, name helpers
//   tools/              the kit zip writer, the icon wrapper, the static server, the installer script
// The real thing (a window, dialogs, the clipboard, a second launch) is e2e/electron.mjs under xvfb-run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const readText = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const main = require('../electron/main.cjs'); // outside Electron this exports the pure helpers only
const hostMod = await import('../src/host.js');
const { browserHost } = hostMod;

/** Seeded PRNG (mulberry32), so a failing corpus can be replayed. */
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ───────────────────────────── electron/main.cjs: resolveAppPath ─────────────────────────────

test('resolveAppPath: app://jdvector/ serves files inside the root; / and folders map to index.html', () => {
  const root = path.resolve('/srv/jdvector/dist');
  const r = (u) => main.resolveAppPath(root, u);
  assert.equal(r('app://jdvector/'), path.join(root, 'index.html'));
  assert.equal(r('app://jdvector'), path.join(root, 'index.html'));
  assert.equal(r('app://jdvector/index.html'), path.join(root, 'index.html'));
  assert.equal(r('app://jdvector/app.js'), path.join(root, 'app.js'));
  assert.equal(r('app://jdvector/app.css?v=3#top'), path.join(root, 'app.css'), 'query and hash are not part of the file');
  assert.equal(r('app://jdvector/sub/dir/'), path.join(root, 'sub', 'dir', 'index.html'));
  assert.equal(r('app://jdvector/a%20b.txt'), path.join(root, 'a b.txt'), 'percent-escapes are decoded');
  assert.equal(r('app://jdvector/%2e/app.js'), path.join(root, 'app.js'));
});

test('resolveAppPath: refuses traversal, backslashes, NUL, bad escapes, foreign hosts and other protocols', () => {
  const root = path.resolve('/srv/jdvector/dist');
  const r = (u) => main.resolveAppPath(root, u);
  // Dot segments the URL parser itself collapses (it also reads %2e as a dot): the file can only be inside the root.
  for (const u of ['app://jdvector/../secret.txt', 'app://jdvector/%2e%2e/secret.txt', 'app://jdvector/%2E%2E/%2E%2E/etc/passwd', 'app://jdvector/a/%2e%2e/%2e%2e/x', 'app://jdvector/%2e%2e/dist-evil/a.txt']) {
    const got = r(u);
    assert.ok(got === null || got.startsWith(root + path.sep), `${u} must never resolve above the root: ${got}`);
  }
  // Encoded slashes survive the parser and only show up after decoding: these must be refused.
  assert.equal(r('app://jdvector/..%2fsecret.txt'), null);
  assert.equal(r('app://jdvector/%2e%2e%2fsecret.txt'), null);
  assert.equal(r('app://jdvector/%2E%2E%2F%2E%2E%2Fetc%2Fpasswd'), null);
  assert.equal(r('app://jdvector/sub/..%2f..%2fsecret'), null);
  assert.equal(r('app://jdvector/..%2fdist-evil%2fa.txt'), null, 'a sibling folder that merely starts with the root name is outside it');
  assert.equal(r('app://jdvector/..%2f..%2f..%2f..%2f..%2f..%2fetc%2fpasswd'), null);
  // backslashes (Windows separators) are refused, escaped or not
  assert.equal(r('app://jdvector/..%5Csecret.txt'), null);
  assert.equal(r('app://jdvector/a%5Cb'), null);
  assert.equal(r('app://jdvector/a\\b'), null);
  // NUL and broken escapes
  assert.equal(r('app://jdvector/a%00b'), null);
  assert.equal(r('app://jdvector/%E0%A4%A'), null);
  assert.equal(r('app://jdvector/%'), null);
  // not ours: other hosts, other protocols, not URLs at all
  assert.equal(r('app://evil/index.html'), null);
  assert.equal(r('app://jdvector.evil.com/index.html'), null);
  assert.equal(r('app://jdvectorx/index.html'), null);
  assert.equal(r('app://user@jdvector.evil.com/index.html'), null);
  assert.equal(r('https://jdvector/index.html'), null);
  assert.equal(r('file:///etc/passwd'), null);
  assert.equal(r('http://127.0.0.1/index.html'), null);
  assert.equal(r('not a url'), null);
  assert.equal(r(''), null);
  assert.equal(r(undefined), null);
  assert.equal(r(null), null);
  // a root with a trailing slash or dots in it behaves the same
  assert.equal(main.resolveAppPath('/srv/jdvector/dist/', 'app://jdvector/app.js'), path.join(root, 'app.js'));
  assert.equal(main.resolveAppPath('/srv/jdvector/other/../dist', 'app://jdvector/app.js'), path.join(root, 'app.js'));
});

test('mimeFor: the types the app serves', () => {
  const m = main.mimeFor;
  assert.equal(m('index.html'), 'text/html; charset=utf-8');
  assert.equal(m('app.js'), 'text/javascript; charset=utf-8');
  assert.equal(m('app.css'), 'text/css; charset=utf-8');
  assert.equal(m('x.json'), 'application/json; charset=utf-8');
  assert.equal(m('a.svg'), 'image/svg+xml');
  assert.equal(m('a.PNG'), 'image/png', 'any case');
  assert.equal(m('a.ico'), 'image/x-icon');
  assert.equal(m('a.wasm'), 'application/wasm');
  assert.equal(m('app.js.map'), 'application/json; charset=utf-8');
  assert.equal(m('third-party-licenses.txt'), 'text/plain; charset=utf-8', 'the license list the About box reads');
  assert.equal(m('noext'), 'application/octet-stream');
  assert.equal(m('weird.xyz'), 'application/octet-stream');
});

// ───────────────────────────── electron/main.cjs: pickOpenPaths ─────────────────────────────

test('pickOpenPaths keeps .jdv / .svg / .dxf in any case, skips flags, the program itself and other files', () => {
  const cwd = path.resolve('/work/jobs');
  const pick = (argv) => main.pickOpenPaths(argv, cwd);
  assert.deepEqual(pick(['C:\\Users\\J\\JD Vector\\JD Vector.exe']), []);
  assert.deepEqual(pick(['/usr/bin/electron', '.', 'a.jdv']), [path.join(cwd, 'a.jdv')], 'dev run: "electron . file"');
  assert.deepEqual(pick(['exe', 'a.jdv', 'B.SVG', 'c.DXf', 'D.Jdv']), ['a.jdv', 'B.SVG', 'c.DXf', 'D.Jdv'].map((f) => path.join(cwd, f)));
  assert.deepEqual(pick(['exe', 'notes.txt', 'x.pdf', 'y.png', 'z.dwg', 'noext', 'a.jdv.exe', '.jdv']), [], 'other types, and names that only contain an extension');
  assert.deepEqual(pick(['exe', '--no-sandbox', '--remote-debugging-port=9222', '--x.jdv', '-psn_0_1', 'ok.svg']), [path.join(cwd, 'ok.svg')], 'flags are skipped even when they end in an extension');
  assert.deepEqual(pick(['exe', '/abs/dir/My Part.jdv', 'rel/dir/part.dxf']), [path.resolve('/abs/dir/My Part.jdv'), path.join(cwd, 'rel', 'dir', 'part.dxf')]);
  assert.deepEqual(pick(['exe', '', null, undefined, 42, {}, 'ok.jdv']), [path.join(cwd, 'ok.jdv')], 'junk entries are ignored');
  assert.deepEqual(pick(['exe.jdv']), [], 'argv[0] is the program, whatever it is called');
  assert.deepEqual(pick(undefined), []);
  assert.deepEqual(pick([]), []);
  assert.deepEqual(main.pickOpenPaths(['exe', 'rel.jdv']), [path.resolve(process.cwd(), 'rel.jdv')], 'cwd defaults to the process folder');
});

// ───────────────────────────── electron/main.cjs: autosave names ─────────────────────────────

const AUTOSAVE_EXAMPLES = [
  ['M-101 / Level 1', 'M-101 - Level 1'], ['a\\b', 'a - b'], ['a//b', 'a - b'], ['a \\ b', 'a - b'],
  ['con', '_con'], ['CON.txt', '_CON.txt'], ['Prn', '_Prn'], ['nul', '_nul'], ['aux.', '_aux'], ['com1', '_com1'], ['COM9.jdv', '_COM9'], ['lpt3.x', '_lpt3.x'],
  ['com10', 'com10'], ['console', 'console'], ['Comet', 'Comet'], ['CON .jdv', '_CON'],
  ['name.jdv', 'name'], ['Name.JDV', 'Name'], ['x.jdv.jdv', 'x'], ['a.jdv .jdv', 'a'], ['a.jdv.', 'a'], ['.jdv', 'untitled'],
  ['', 'untitled'], [null, 'untitled'], [undefined, 'untitled'], ['   ', 'untitled'], ['...', 'untitled'], ['<>', 'untitled'], [' . ', 'untitled'],
  ['a<b>c:d"e|f?g*h', 'abcdefgh'], ['tab\there', 'tabhere'], ['bell\x07x', 'bellx'], ['name. . ', 'name'], ['  lead  and  trail  ', 'lead and trail'],
  ['x'.repeat(300), 'x'.repeat(100)], ['é'.repeat(150), 'é'.repeat(100)], ['a'.repeat(99) + ' b', 'a'.repeat(99)],
  [12345, '12345'], [{ toString: () => 'obj' }, 'obj'],
];

test('safeAutosaveName: the file-name rule (main.cjs)', () => {
  for (const [input, want] of AUTOSAVE_EXAMPLES) assert.equal(main.safeAutosaveName(input), want, `safeAutosaveName(${JSON.stringify(input)})`);
  const emoji = main.safeAutosaveName('😀'.repeat(150));
  assert.equal(Array.from(emoji).length, 100, 'cut at 100 characters, not 100 UTF-16 units');
  assert.equal(Buffer.from(emoji, 'utf8').toString('utf8'), emoji, 'no half of a surrogate pair is left');
});

/** Strings that stress the rule: separators, device names, extensions, trims, long runs, astral characters, controls. */
function autosaveCorpus() {
  const rng = prng(20261010);
  const pieces = ['.jdv', '.JDV', '.', ' ', '  ', '/', '\\', ':', '"', '<', '>', '|', '?', '*', '\t', '\x00', '\x1f', 'con', 'CON', 'prn', 'aux', 'nul', 'com1', 'COM9', 'lpt1', 'LPT9',
    'a', 'B', '7', '-', '_', 'é', '中', '😀', '\ufeff', '\u00a0', 'Level', 'M-101', 'x'.repeat(40), '.txt'];
  const out = AUTOSAVE_EXAMPLES.map(([s]) => s);
  for (let i = 0; i < 4000; i++) {
    let s = '';
    for (let k = 1 + Math.floor(rng() * 9); k > 0; k--) s += pieces[Math.floor(rng() * pieces.length)];
    out.push(s);
  }
  return out;
}

test('safeAutosaveName: always a safe, short, non-empty file name, and applying it twice changes nothing', () => {
  const device = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;
  for (const input of autosaveCorpus()) {
    const s = main.safeAutosaveName(input);
    const why = `safeAutosaveName(${JSON.stringify(String(input))}) = ${JSON.stringify(s)}`;
    assert.ok(s.length > 0, `non-empty: ${why}`);
    assert.ok(!/[\\/<>:"|?*\x00-\x1f]/.test(s), `no illegal characters: ${why}`);
    assert.ok(Array.from(s).length <= 100, `at most 100 characters: ${why}`);
    assert.ok(!/^[. ]|[. ]$/.test(s), `no leading or trailing dot or space: ${why}`);
    assert.ok(!/\.jdv$/i.test(s), `the store adds .jdv itself: ${why}`);
    assert.ok(!device.test(s), `not a Windows device name: ${why}`);
    assert.equal(main.safeAutosaveName(s), s, `idempotent: ${why}`);
  }
});

test('safeAutosaveName: src/host.js (browser fallback) and electron/main.cjs apply the same rule', () => {
  for (const input of autosaveCorpus()) assert.equal(hostMod.safeAutosaveName(input), main.safeAutosaveName(input), `same name for ${JSON.stringify(String(input))}`);
});

// ───────────────────────────── electron/main.cjs: recent files, bytes, dialog filters ─────────────────────────────

test('addRecentEntry: newest first, moved to the front, 15 at most, bad entries dropped', () => {
  const add = main.addRecentEntry;
  const one = add([], '/a/x.jdv', 1000, false);
  assert.deepEqual(one, [{ path: '/a/x.jdv', name: 'x.jdv', time: 1000 }]);
  const two = add(one, '/a/y.svg', 2000, false);
  assert.deepEqual(two.map((e) => e.name), ['y.svg', 'x.jdv']);
  const again = add(two, '/a/x.jdv', 3000, false);
  assert.deepEqual(again.map((e) => [e.name, e.time]), [['x.jdv', 3000], ['y.svg', 2000]], 'the same file is moved up, not listed twice');
  assert.equal(add(again, '/a/X.JDV', 4000, false).length, 3, 'case matters on Linux and macOS');
  assert.equal(add(again, '/a/X.JDV', 4000, true).length, 2, 'case does not matter on Windows');
  assert.deepEqual(add([null, 7, {}, { path: 5 }, { path: '/ok.jdv', name: 'ok.jdv', time: 1 }], '/n.jdv', 9, false).map((e) => e.path), ['/n.jdv', '/ok.jdv']);
  assert.deepEqual(add('nonsense', '/a.jdv', 1, false).map((e) => e.path), ['/a.jdv']);
  let list = [];
  for (let i = 0; i < 40; i++) list = add(list, `/jobs/part-${i}.jdv`, i, false);
  assert.equal(list.length, 15);
  assert.equal(list[0].name, 'part-39.jdv');
  assert.equal(list[14].name, 'part-25.jdv');
  assert.equal(add([], path.join(path.resolve('/jobs'), 'bracket.jdv'), 1, true)[0].name, 'bracket.jdv', 'the name is the last part of the path');
});

test('toBuffer: strings are UTF-8, typed arrays keep their own window, anything else is refused', () => {
  const b = main.toBuffer;
  assert.deepEqual([...b('é中')], [...Buffer.from('é中', 'utf8')]);
  assert.deepEqual([...b('')], []);
  const big = new Uint8Array([1, 2, 3, 4, 5, 6]);
  assert.deepEqual([...b(big.subarray(2, 5))], [3, 4, 5], 'a view is not the whole buffer behind it');
  assert.deepEqual([...b(new Uint8Array([9, 8]))], [9, 8]);
  assert.deepEqual([...b(new Uint8Array([7, 6]).buffer)], [7, 6]);
  assert.deepEqual([...b(Buffer.from([1, 2]))], [1, 2]);
  for (const bad of [null, undefined, 42, {}, [1, 2], true]) assert.throws(() => b(bad), { name: 'TypeError', message: 'data must be a string or bytes' });
});

test('toFilters: dialog filters from the page are cleaned; anything unusable becomes All files', () => {
  const f = main.toFilters;
  const all = [{ name: 'All files', extensions: ['*'] }];
  assert.deepEqual(f([{ name: 'AlmostVector drawing (*.jdv)', extensions: ['jdv'] }]), [{ name: 'AlmostVector drawing (*.jdv)', extensions: ['jdv'] }]);
  assert.deepEqual(f([{ name: 'x', extensions: ['*.svg', '.dxf', 'png'] }]), [{ name: 'x', extensions: ['svg', 'dxf', 'png'] }]);
  assert.deepEqual(f([{ name: 'any', extensions: ['*'] }]), [{ name: 'any', extensions: ['*'] }]);
  assert.deepEqual(f([{ name: 'bad', extensions: ['a b', 'c/d', 'e:f', '', 7] }]), all);
  assert.deepEqual(f([null, 5, 'x', { name: 1, extensions: ['x'] }, { name: 'n', extensions: 'x' }, { extensions: ['x'] }]), all);
  assert.deepEqual(f([{ name: 'ok', extensions: ['jdv'] }, { name: 'bad', extensions: ['a b'] }]), [{ name: 'ok', extensions: ['jdv'] }], 'only the usable filters stay');
  assert.deepEqual(f(undefined), all);
  assert.deepEqual(f([]), all);
  assert.equal(f([{ name: 'n'.repeat(500), extensions: ['jdv'] }])[0].name.length, 120);
});

// ───────────────────────────── electron/main.cjs: what its source promises ─────────────────────────────

const mainSrc = readText('electron/main.cjs');

test('main.cjs: sandboxed, isolated window; app:// protocol; one instance; test overrides only when unpackaged', () => {
  assert.match(mainSrc, /contextIsolation:\s*true/);
  assert.match(mainSrc, /sandbox:\s*true/);
  assert.match(mainSrc, /nodeIntegration:\s*false/);
  assert.match(mainSrc, /preload:\s*path\.join\(__dirname,\s*'preload\.cjs'\)/);
  assert.match(mainSrc, /registerSchemesAsPrivileged\(\[\s*\{\s*scheme:\s*'app'/);
  assert.match(mainSrc, /requestSingleInstanceLock\(\)/);
  assert.match(mainSrc, /setAppUserModelId\('com\.jdfab\.jdvector'\)/);
  assert.match(mainSrc, /const APP_HOST = 'jdvector'/);
  for (const v of ['JDVECTOR_USER_DATA', 'JDVECTOR_DIST_DIR']) {
    const lines = mainSrc.split('\n').filter((l) => l.includes(`process.env.${v}`));
    assert.ok(lines.length >= 1 && lines.every((l) => l.includes('!app.isPackaged')), `${v} is read only when the app is not packaged`);
  }
  assert.match(mainSrc, /will-navigate[^\n]*isAppUrl/, 'the window never navigates away from app://');
  assert.match(mainSrc, /setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/);
});

test('main.cjs: the close question says what JD PDF says (Save / Don\'t Save / Cancel)', () => {
  assert.match(mainSrc, /buttons:\s*\['Save', "Don't Save", 'Cancel'\]/);
  assert.match(mainSrc, /defaultId:\s*0,\s*cancelId:\s*2/);
  assert.match(mainSrc, /`Save changes to \$\{st\.name\}\?`/);
  assert.match(mainSrc, /'Save your changes\?'/);
  assert.match(mainSrc, /message: 'Saving failed'/);
  assert.match(mainSrc, /askPage\('host:request-dirty-state'/);
  assert.match(mainSrc, /askPage\('host:request-save'\)/);
});

test('package.json names the program the way the shell, the installer and the folders expect', () => {
  const pkg = JSON.parse(readText('package.json'));
  assert.equal(pkg.productName, 'AlmostVector', '%APPDATA%\\AlmostVector comes from productName');
  assert.equal(pkg.name, 'jdvector');
  assert.equal(pkg.main, 'electron/main.cjs');
  assert.equal(pkg.type, 'module', 'src/*.js are ES modules; the shell files are .cjs');
  assert.ok(fs.existsSync(path.join(ROOT, pkg.main)));
});

// ───────────────────────────── electron/preload.cjs against a stub of Electron ─────────────────────────────

const flush = () => new Promise((r) => setImmediate(r));

/** Runs preload.cjs with a fake `electron` (it may require nothing else, as in a sandbox). */
function loadPreload({ withWebUtils = true } = {}) {
  const src = fs.readFileSync(path.join(ROOT, 'electron/preload.cjs'), 'utf8');
  const rec = { exposed: null, invoked: [], sent: [], listeners: new Map(), invokeImpl: async () => 'ok', pathFor: () => '' };
  const electron = {
    ...(withWebUtils ? { webUtils: { getPathForFile: (file) => rec.pathFor(file) } } : {}),
    contextBridge: { exposeInMainWorld: (name, api) => { rec.exposed = { name, api }; } },
    ipcRenderer: {
      invoke: (channel, ...args) => { rec.invoked.push({ channel, args }); return rec.invokeImpl(channel, ...args); },
      send: (channel, payload) => { rec.sent.push({ channel, payload }); },
      on: (channel, fn) => { rec.listeners.set(channel, fn); },
    },
  };
  const fakeRequire = (name) => {
    if (name === 'electron') return electron;
    throw new Error(`a sandboxed preload may only require electron, not ${name}`);
  };
  new Function('require', src)(fakeRequire);
  return rec;
}

const BRIDGE_CALLS = [
  ['importFile', [{ multi: true }], 'file:import'], ['readFile', ['/a.jdv'], 'file:read'], ['exportFile', [{ defaultName: 'x.jdv', data: 'd' }], 'file:export'],
  ['writeFile', [{ path: '/a.jdv', data: 'd', overwrite: true }], 'file:write'], ['getPrefs', [], 'prefs:get'], ['setPrefs', [{ a: 1 }], 'prefs:set'],
  ['getRecent', [], 'recent:get'], ['addRecent', ['/a.jdv'], 'recent:add'], ['clearRecent', [], 'recent:clear'],
  ['autosaveWrite', [{ name: 'n', data: 'd' }], 'autosave:write'], ['autosaveList', [], 'autosave:list'], ['autosaveRead', ['n'], 'autosave:read'], ['autosaveClear', ['n'], 'autosave:clear'],
  ['clipboardWrite', [{ text: 't', svg: '<svg/>' }], 'clipboard:write'], ['clipboardRead', [], 'clipboard:read'],
  ['appInfo', [], 'app:info'], ['showItemInFolder', ['/a.jdv'], 'shell:showItem'], ['setTitle', ['t'], 'win:setTitle'], ['setDirty', [true], 'win:setDirty'],
];

test('preload: exposes window.jdvectorHost with exactly the methods the browser fallback has', () => {
  const { exposed } = loadPreload();
  assert.equal(exposed.name, 'jdvectorHost');
  const bridge = Object.keys(exposed.api).sort();
  const fallback = Object.keys(browserHost).filter((k) => k !== 'isDesktop').sort();
  assert.deepEqual(bridge, fallback, 'src/host.js browserHost and electron/preload.cjs must offer the same names (isDesktop is added by defaultHost)');
  for (const k of bridge) assert.equal(typeof exposed.api[k], 'function', k);
  assert.equal(browserHost.isDesktop, false);
});

test('preload: every method invokes its own channel with its own arguments', async () => {
  const rec = loadPreload();
  for (const [method, args, channel] of BRIDGE_CALLS) {
    rec.invoked.length = 0;
    rec.invokeImpl = async () => `answer:${channel}`;
    assert.equal(await rec.exposed.api[method](...args), `answer:${channel}`, `${method} resolves the main process answer`);
    assert.deepEqual(rec.invoked, [{ channel, args }], method);
  }
  rec.exposed.api.rendererReady();
  assert.deepEqual(rec.sent.at(-1), { channel: 'renderer:ready', payload: undefined });
});

test('preload: channels match electron/main.cjs one to one (no handler without a caller, no call without a handler)', () => {
  const preload = readText('electron/preload.cjs');
  const handled = [...mainSrc.matchAll(/(?<![.\w])handle\('([^']+)'/g)].map((m) => m[1]).sort();
  const invoked = [...preload.matchAll(/invoke\('([^']+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(invoked, handled, 'invoke() channels in preload.cjs vs handle() channels in main.cjs');
  assert.deepEqual(BRIDGE_CALLS.map((c) => c[2]).sort(), handled, 'the channels this test table covers');
  const mainOn = [...new Set([...mainSrc.matchAll(/ipcMain\.on\('([^']+)'/g)].map((m) => m[1]))].sort();
  const sent = [...new Set([...preload.matchAll(/ipcRenderer\.send\('([^']+)'/g)].map((m) => m[1]))].sort();
  assert.deepEqual(sent, mainOn, 'ipcRenderer.send() channels vs ipcMain.on() channels');
  const toPage = ['open-file', ...[...mainSrc.matchAll(/askPage\('([^']+)'/g)].map((m) => m[1])].sort();
  const fromMain = [...preload.matchAll(/ipcRenderer\.on\('([^']+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(fromMain, [...new Set(toPage)].sort(), 'what main sends to the page vs what preload listens for');
  assert.match(mainSrc, /webContents\.send\('open-file'/);
});

test('preload: pathForFile gives the path of a File dropped on the window, and null for a File that is not on disk', () => {
  const rec = loadPreload();
  const api = rec.exposed.api;
  const dropped = { name: 'bracket.dxf' };
  rec.pathFor = (file) => (file === dropped ? 'C:\\Jobs\\bracket.dxf' : '');
  assert.equal(api.pathForFile(dropped), 'C:\\Jobs\\bracket.dxf', 'a File Electron can trace to a file on disk');
  assert.equal(api.pathForFile({ name: 'made-in-the-page.svg' }), null, 'Electron answers an empty string for a File built in script: null, never ""');
  rec.pathFor = () => { throw new TypeError('The argument must be a File'); };
  assert.equal(api.pathForFile('not a file'), null, 'a thing that is no File is no path (and never throws into the page)');
  assert.equal(api.pathForFile(undefined), null);
  rec.pathFor = () => 42;
  assert.equal(api.pathForFile({}), null, 'anything but text is no path');
  const bare = loadPreload({ withWebUtils: false });
  assert.equal(bare.exposed.api.pathForFile({}), null, 'an Electron without webUtils: no path, no crash');
  assert.equal(browserHost.pathForFile({ name: 'a.svg' }), null, 'a browser never knows a path');
  assert.ok(!bare.invoked.length && !rec.invoked.length, 'it asks no one: the answer comes from the page\'s own process');
});

test('preload: main process errors reach the page as plain messages', async () => {
  const rec = loadPreload();
  rec.invokeImpl = async () => { throw new Error("Error invoking remote method 'file:read': Error: readFile: absolute path required"); };
  await assert.rejects(rec.exposed.api.readFile('x'), (e) => e instanceof Error && e.message === 'readFile: absolute path required');
  rec.invokeImpl = async () => { throw new Error("Error invoking remote method 'file:write': TypeError: data must be a string or bytes"); };
  await assert.rejects(rec.exposed.api.writeFile({}), { message: 'data must be a string or bytes' });
  rec.invokeImpl = async () => { throw new Error('plain failure'); };
  await assert.rejects(rec.exposed.api.getPrefs(), { message: 'plain failure' });
  rec.invokeImpl = async () => { throw 'a string, not an Error'; };
  await assert.rejects(rec.exposed.api.getPrefs(), { message: 'a string, not an Error' });
});

test('preload: files opened before the page listens are queued, then delivered once, in order', () => {
  const rec = loadPreload();
  const open = rec.listeners.get('open-file');
  open({}, '/a.jdv');
  open({}, '/b.svg');
  const got = [];
  const off = rec.exposed.api.onOpenFile((p) => got.push(p));
  assert.deepEqual(got, ['/a.jdv', '/b.svg'], 'the queue is handed to the first listener');
  open({}, '/c.dxf');
  assert.deepEqual(got, ['/a.jdv', '/b.svg', '/c.dxf']);
  const second = [];
  const off2 = rec.exposed.api.onOpenFile((p) => second.push(p));
  assert.deepEqual(second, [], 'the queue was emptied: a second listener only gets what comes next');
  open({}, '/d.jdv');
  assert.deepEqual([got.length, second], [4, ['/d.jdv']]);
  off();
  open({}, '/e.jdv');
  assert.deepEqual([got.length, second], [4, ['/d.jdv', '/e.jdv']], 'unsubscribed: no more files');
  off2();
  open({}, '/queued-again.jdv');
  const third = [];
  rec.exposed.api.onOpenFile((p) => third.push(p));
  assert.deepEqual(third, ['/queued-again.jdv'], 'with no listener left the queue starts again');
  assert.throws(() => rec.exposed.api.onOpenFile('nope'), { name: 'TypeError' });
  const boom = loadPreload();
  boom.exposed.api.onOpenFile(() => { throw new Error('listener failed'); });
  assert.doesNotThrow(() => boom.listeners.get('open-file')({}, '/x.jdv'), 'a failing listener never breaks the shell');
});

test('preload: the dirty-state and save questions are answered through host:reply', async () => {
  const rec = loadPreload();
  const ask = (channel, id) => rec.listeners.get(channel)({}, id);
  const replies = () => rec.sent.filter((s) => s.channel === 'host:reply').map((s) => s.payload).sort((a, b) => a.id - b.id);
  // no handler registered yet
  ask('host:request-dirty-state', 1);
  ask('host:request-save', 2);
  await flush();
  assert.deepEqual(replies(), [{ id: 1, error: 'no handler registered' }, { id: 2, error: 'no handler registered' }]);
  rec.sent.length = 0;
  // handlers (sync and async), answers shaped for the main process
  const offDirty = rec.exposed.api.onRequestDirtyState(() => ({ dirty: 1, name: 'bracket.jdv' }));
  rec.exposed.api.onRequestSave(async () => undefined);
  ask('host:request-dirty-state', 3);
  ask('host:request-save', 4);
  await flush();
  assert.deepEqual(replies(), [{ id: 3, value: { dirty: true, name: 'bracket.jdv' } }, { id: 4, value: true }], 'a save that answers nothing counts as saved');
  rec.sent.length = 0;
  rec.exposed.api.onRequestDirtyState(async () => ({ dirty: false }));
  rec.exposed.api.onRequestSave(() => false);
  ask('host:request-dirty-state', 5);
  ask('host:request-save', 6);
  await flush();
  assert.deepEqual(replies(), [{ id: 5, value: { dirty: false, name: '' } }, { id: 6, value: false }], 'Save answering false keeps the window open');
  rec.sent.length = 0;
  rec.exposed.api.onRequestDirtyState(() => { throw new Error('page broke'); });
  rec.exposed.api.onRequestSave(() => Promise.reject(new Error('disk full')));
  ask('host:request-dirty-state', 7);
  ask('host:request-save', 8);
  await flush();
  assert.deepEqual(replies(), [{ id: 7, error: 'page broke' }, { id: 8, error: 'disk full' }]);
  // an old unsubscribe does not remove a newer handler
  rec.sent.length = 0;
  offDirty();
  ask('host:request-dirty-state', 9);
  await flush();
  assert.deepEqual(replies(), [{ id: 9, error: 'page broke' }], 'only the handler that was registered by that call is removed');
});

// ───────────────────────────── src/host.js: the browser fallback ─────────────────────────────

function memoryStorage({ failWrites = false } = {}) {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => {
      if (failWrites) throw new Error('QuotaExceededError');
      m.set(k, String(v));
    },
    removeItem: (k) => { m.delete(k); },
    key: (i) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
    map: m,
  };
}

/** Runs `fn` with these globals in place (Node 22 has its own `navigator`), then puts everything back. */
async function withGlobals(globals, fn) {
  const saved = new Map();
  for (const [k, v] of Object.entries(globals)) {
    saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
  try {
    return await fn();
  } finally {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  }
}

const fakeClipboard = ({ blockWrite = false, blockRead = false } = {}) => {
  const c = { text: null, writeText: async (t) => { if (blockWrite) throw new Error('denied'); c.text = t; }, readText: async () => { if (blockRead || c.text === null) throw new Error('denied'); return c.text; } };
  return c;
};

test('host.js: the filters and file-name helpers', () => {
  const h = hostMod;
  assert.deepEqual(h.JDV_FILTER, { name: 'AlmostVector drawing (*.jdv)', extensions: ['jdv'] });
  assert.deepEqual(h.SVG_FILTER, { name: 'SVG drawing (*.svg)', extensions: ['svg'] });
  assert.deepEqual(h.DXF_FILTER, { name: 'DXF drawing (*.dxf)', extensions: ['dxf'] });
  assert.deepEqual(h.PDF_FILTER, { name: 'PDF files (*.pdf)', extensions: ['pdf'] });
  assert.deepEqual(h.PNG_FILTER, { name: 'PNG image (*.png)', extensions: ['png'] });
  assert.deepEqual(h.OPEN_FILTERS.map((f) => f.extensions), [['jdv', 'svg', 'dxf'], ['jdv'], ['svg'], ['dxf']], 'all drawings first: jdv, svg, dxf');
  assert.equal(h.basename('C:\\Jobs\\bracket.jdv'), 'bracket.jdv');
  assert.equal(h.basename('/x/y.svg'), 'y.svg');
  assert.equal(h.basename('plain.dxf'), 'plain.dxf');
  assert.equal(h.basename(null), '');
  assert.equal(h.dirname('C:\\Jobs\\bracket.jdv'), 'C:\\Jobs');
  assert.equal(h.dirname('/x/y.svg'), '/x');
  assert.equal(h.dirname('plain.dxf'), '');
  assert.equal(h.joinPath('C:\\Jobs', 'a.jdv'), 'C:\\Jobs\\a.jdv');
  assert.equal(h.joinPath('/home/j', 'a.jdv'), '/home/j/a.jdv');
  assert.equal(h.joinPath('', 'a.jdv'), 'a.jdv');
  assert.equal(h.safeFileName('M-101 / Level 1'), 'M-101 - Level 1');
  assert.equal(h.safeFileName('a<b>:"|?*c.'), 'abc');
  assert.equal(h.safeFileName('   '), 'file');
  assert.equal(h.safeFileName(null), 'file');
  assert.equal(h.safeFileName('x'.repeat(400)).length, 150);
  assert.equal(h.ensureExtension('part', [h.JDV_FILTER]), 'part.jdv');
  assert.equal(h.ensureExtension('part.svg', [h.JDV_FILTER]), 'part.svg', 'a name that has an extension keeps it');
  assert.equal(h.ensureExtension('part', [{ name: 'any', extensions: ['*'] }, h.DXF_FILTER]), 'part.dxf');
  assert.equal(h.ensureExtension('', [h.SVG_FILTER]), 'drawing.svg');
  assert.equal(h.ensureExtension('part', []), 'part');
});

test('host.js: looksLikeSvg recognises SVG source, not other text', () => {
  const l = hostMod.looksLikeSvg;
  assert.ok(l('<svg xmlns="http://www.w3.org/2000/svg"/>'));
  assert.ok(l('  \n<svg>'));
  assert.ok(l('<SVG width="1">'));
  assert.ok(l('<?xml version="1.0"?><svg/>'));
  assert.ok(l('\uFEFF<svg>'), 'a byte order mark in front');
  assert.ok(!l('<svgx>'));
  assert.ok(!l('a <svg> inside'));
  assert.ok(!l('plain words'));
  assert.ok(!l(''));
  assert.ok(!l(null));
  assert.ok(!l(42));
});

test('host.js: defaultHost is the bridge (with isDesktop) when window.jdvectorHost exists, else the browser fallback', async () => {
  assert.equal(hostMod.defaultHost(), browserHost, 'no window in Node');
  const bridge = { appInfo: async () => ({ version: '1' }), custom: () => 7 };
  await withGlobals({ window: { jdvectorHost: bridge } }, () => {
    const h = hostMod.defaultHost();
    assert.equal(h.isDesktop, true);
    assert.equal(h.custom(), 7);
    assert.notEqual(h, browserHost);
  });
  await withGlobals({ window: {} }, () => assert.equal(hostMod.defaultHost(), browserHost));
});

test('host.js browser fallback: prefs, recent files', async () => {
  await withGlobals({ localStorage: memoryStorage() }, async () => {
    const h = browserHost;
    assert.deepEqual(await h.getPrefs(), {});
    assert.deepEqual(await h.setPrefs({ jdvector: { lastDir: 'C:\\Jobs' }, n: 1 }), { jdvector: { lastDir: 'C:\\Jobs' }, n: 1 });
    assert.deepEqual(await h.getPrefs(), { jdvector: { lastDir: 'C:\\Jobs' }, n: 1 });
    assert.deepEqual(await h.setPrefs(null), {}, 'junk becomes an empty object');
    assert.deepEqual(await h.getPrefs(), {});

    assert.deepEqual(await h.getRecent(), []);
    assert.deepEqual(await h.addRecent('relative.jdv'), [], 'a browser has no paths: nothing is remembered for a bare name');
    assert.deepEqual(await h.addRecent(null), []);
    for (const p of ['C:\\Jobs\\a.jdv', '/home/j/b.svg', '\\\\server\\share\\c.dxf']) await h.addRecent(p);
    assert.deepEqual((await h.getRecent()).map((e) => e.name), ['c.dxf', 'b.svg', 'a.jdv'], 'absolute Windows, POSIX and UNC paths all count');
    assert.deepEqual((await h.addRecent('C:\\Jobs\\a.jdv')).map((e) => e.name), ['a.jdv', 'c.dxf', 'b.svg'], 'moved to the front');
    for (let i = 0; i < 30; i++) await h.addRecent(`/jobs/p${i}.jdv`);
    assert.equal((await h.getRecent()).length, 15);
    await h.clearRecent();
    assert.deepEqual(await h.getRecent(), []);
  });
});

test('host.js browser fallback: storage that refuses writes falls back to memory', async () => {
  await withGlobals({ localStorage: memoryStorage({ failWrites: true }) }, async () => {
    const h = browserHost;
    await h.setPrefs({ kept: 'in memory' });
    assert.deepEqual(await h.getPrefs(), { kept: 'in memory' });
    await h.autosaveWrite({ name: 'quota-test', data: 'abc' });
    assert.equal(await h.autosaveRead('quota-test'), 'abc');
    assert.ok((await h.autosaveList()).some((e) => e.name === 'quota-test'));
    await h.autosaveClear('quota-test');
    assert.equal(await h.autosaveRead('quota-test'), null);
  });
  await withGlobals({ localStorage: { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); }, key() { throw new Error('blocked'); }, get length() { throw new Error('blocked'); } } }, async () => {
    const h = browserHost;
    await h.setPrefs({ x: 1 });
    assert.deepEqual(await h.getPrefs(), { x: 1 }, 'storage that throws on every call still works from memory');
    await h.setPrefs({});
  });
});

test('host.js browser fallback: autosave write, list (newest first), read, clear', async () => {
  const realNow = Date.now;
  let clock = 1_000_000;
  Date.now = () => (clock += 1000);
  try {
    await withGlobals({ localStorage: memoryStorage() }, async () => {
      const h = browserHost;
      const text = '{"format":"jdvector"}\u00e9\u4e2d\u{1F600}';
      const w1 = await h.autosaveWrite({ name: 'M-101 / Level 1.jdv', data: text });
      assert.equal(w1.name, 'M-101 - Level 1');
      assert.equal(w1.path, null, 'a browser has no file path');
      assert.equal(w1.size, new TextEncoder().encode(text).length, 'size in UTF-8 bytes');
      const w2 = await h.autosaveWrite({ name: 'second', data: 'two' });
      assert.ok(w2.time > w1.time);
      assert.deepEqual((await h.autosaveList()).map((e) => e.name), ['second', 'M-101 - Level 1'], 'newest first');
      assert.deepEqual(Object.keys((await h.autosaveList())[0]).sort(), ['name', 'path', 'size', 'time']);
      assert.equal(await h.autosaveRead('M-101 - Level 1'), text);
      assert.equal(await h.autosaveRead('M-101 / Level 1.jdv'), text, 'the same name in any spelling finds the same autosave');
      assert.equal(await h.autosaveRead('never written'), null);
      await h.autosaveWrite({ name: 'M-101 - Level 1', data: 'newer' });
      assert.equal(await h.autosaveRead('M-101 - Level 1'), 'newer', 'the last write wins');
      assert.deepEqual((await h.autosaveList()).map((e) => e.name), ['M-101 - Level 1', 'second']);
      assert.equal(await h.autosaveClear('second'), true);
      assert.equal(await h.autosaveClear('second'), true, 'clearing what is not there is fine');
      assert.deepEqual((await h.autosaveList()).map((e) => e.name), ['M-101 - Level 1']);
      await h.autosaveClear('M-101 - Level 1');
      assert.deepEqual(await h.autosaveList(), []);
      for (const bad of [undefined, null, 42, new Uint8Array(2), {}]) await assert.rejects(h.autosaveWrite({ name: 'x', data: bad }), { name: 'TypeError', message: 'autosaveWrite: data must be a string' });
      await assert.rejects(h.autosaveWrite(), { name: 'TypeError' });
      assert.deepEqual(await h.autosaveList(), [], 'a refused write leaves nothing behind');
    });
  } finally {
    Date.now = realNow;
  }
});

test('host.js browser fallback: clipboard (svg travels as the text, a blocked clipboard keeps the last copy)', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0L5 5"/></svg>';
  const clip = fakeClipboard();
  await withGlobals({ navigator: { clipboard: clip } }, async () => {
    const h = browserHost;
    assert.equal(await h.clipboardWrite({ text: 'plain words', svg }), true);
    assert.equal(clip.text, svg, 'with an svg the clipboard text is the svg source');
    assert.deepEqual(await h.clipboardRead(), { text: svg, svg });
    await h.clipboardWrite({ text: 'plain words' });
    assert.deepEqual(await h.clipboardRead(), { text: 'plain words', svg: null });
    await h.clipboardWrite({ text: 'ignored', svg: '' });
    assert.equal(clip.text, 'ignored', 'an empty svg counts as none');
    await h.clipboardWrite();
    assert.equal(clip.text, '', 'nothing given: an empty clipboard text');
    clip.text = '<?xml version="1.0"?>\n<svg/>';
    assert.equal((await h.clipboardRead()).svg, clip.text, 'svg copied by another program is recognised by its look');
  });
  const blocked = fakeClipboard({ blockWrite: true, blockRead: true });
  await withGlobals({ navigator: { clipboard: blocked } }, async () => {
    await browserHost.clipboardWrite({ text: 'only here', svg });
    assert.deepEqual(await browserHost.clipboardRead(), { text: svg, svg }, 'the page\'s own last copy answers when the clipboard cannot be read');
  });
  await withGlobals({ navigator: {} }, async () => {
    await browserHost.clipboardWrite({ text: 'no clipboard api' });
    assert.equal((await browserHost.clipboardRead()).text, 'no clipboard api');
  });
});

test('host.js browser fallback: exports download a file named with its extension; the rest is harmless', async () => {
  const anchors = [];
  const timers = [];
  const doc = {
    title: '',
    body: { appendChild: () => {} },
    createElement: (tag) => { const a = { tag, clicked: false, click() { a.clicked = true; }, remove() {}, href: '' }; anchors.push(a); return a; },
  };
  await withGlobals({ document: doc, setTimeout: (fn) => { timers.push(fn); return 0; } }, async () => {
    const h = browserHost;
    assert.equal(await h.exportFile({ defaultName: 'part', data: '{}', filters: [hostMod.JDV_FILTER] }), 'part.jdv');
    assert.equal(anchors[0].download, 'part.jdv');
    assert.ok(anchors[0].clicked && anchors[0].href.startsWith('blob:'));
    assert.equal(await h.exportFile({ defaultName: 'cut.dxf', data: new Uint8Array([1, 2]), filters: [hostMod.DXF_FILTER] }), 'cut.dxf');
    const saved = await h.writeFile({ path: 'C:\\Jobs\\bracket.jdv', data: 'ü' });
    assert.deepEqual(saved, { path: 'C:\\Jobs\\bracket.jdv', size: 2 });
    assert.equal(anchors.at(-1).download, 'bracket.jdv');
    await assert.rejects(h.readFile('C:\\x.jdv'), /cannot open C:\\x\.jdv in a browser/);
    await h.setTitle('AlmostVector - bracket.jdv');
    assert.equal(doc.title, 'AlmostVector - bracket.jdv');
    assert.equal(await h.setDirty(true), undefined);
    assert.equal(await h.showItemInFolder('/x'), undefined);
    assert.deepEqual(await h.appInfo(), { version: 'browser', platform: 'browser', electron: null });
    for (const sub of [h.onOpenFile, h.onRequestDirtyState, h.onRequestSave]) assert.equal(typeof sub(() => {}), 'function', 'subscribing returns an unsubscribe function');
    assert.equal(h.rendererReady(), undefined);
  });
  for (const t of timers) t(); // the delayed URL cleanup must not throw
});

// ───────────────────────────── tools: icon, kit zip, static server ─────────────────────────────

const pack = await import('../tools/pack-win.mjs');

test('pngToIco wraps one square PNG (<= 256 px) in an .ico, and assets/jdvector.ico is exactly that', () => {
  const png = fs.readFileSync(path.join(ROOT, 'assets/jdvector.png'));
  assert.equal(png.readUInt32BE(16), 256);
  assert.equal(png.readUInt32BE(20), 256);
  const ico = pack.pngToIco(png);
  assert.equal(ico.readUInt16LE(0), 0, 'reserved');
  assert.equal(ico.readUInt16LE(2), 1, 'type: icon');
  assert.equal(ico.readUInt16LE(4), 1, 'one image');
  assert.equal(ico[6], 0, 'width 256 is stored as 0');
  assert.equal(ico[7], 0);
  assert.equal(ico.readUInt16LE(12), 32, '32 bits per pixel');
  assert.equal(ico.readUInt32LE(14), png.length);
  assert.equal(ico.readUInt32LE(18), 22, 'the image follows the 6 + 16 byte header');
  assert.ok(ico.subarray(22).equals(png));
  assert.ok(fs.readFileSync(path.join(ROOT, 'assets/jdvector.ico')).equals(ico), 'assets/jdvector.ico was made from assets/jdvector.png');
  const small = Buffer.from(png);
  small.writeUInt32BE(48, 16);
  small.writeUInt32BE(48, 20);
  assert.equal(pack.pngToIco(small)[6], 48);
  assert.throws(() => pack.pngToIco(Buffer.from('not a png at all, not at all!')), /not a PNG/);
  const wide = Buffer.from(png);
  wide.writeUInt32BE(300, 16);
  assert.throws(() => pack.pngToIco(wide), /square PNG of at most 256/);
  const oblong = Buffer.from(png);
  oblong.writeUInt32BE(100, 20);
  assert.throws(() => pack.pngToIco(oblong), /square PNG of at most 256/);
});

/** Reads a zip with no help from a library: every entry's name, flags, method, crc and (inflated) content. */
function readZip(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(eocd >= 0, 'end of central directory record');
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50, 'central directory header');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    assert.equal(buf.readUInt32LE(local), 0x04034b50, 'local file header');
    const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(dataStart, dataStart + csize);
    const content = method === 8 ? zlib.inflateRawSync(raw) : raw;
    entries.push({ name, flags, method, crc, usize, content });
    p += 46 + nameLen + extraLen + commentLen;
  }
  assert.equal(p - cdOffset, cdSize, 'central directory size');
  return entries;
}

test('zipFolder writes a valid zip: one top folder, UTF-8 names, empty files, folders, deflate where it helps', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jdv-zip-'));
  try {
    const src = path.join(tmp, 'kit-src');
    fs.mkdirSync(path.join(src, 'sub', 'deep'), { recursive: true });
    fs.mkdirSync(path.join(src, 'empty-dir'));
    const text = Buffer.from('JD Vector '.repeat(5000));
    const rnd = prng(7);
    const noise = Buffer.from(Array.from({ length: 3000 }, () => Math.floor(rnd() * 256)));
    fs.writeFileSync(path.join(src, 'a.txt'), text);
    fs.writeFileSync(path.join(src, 'noise.bin'), noise);
    fs.writeFileSync(path.join(src, 'empty.txt'), '');
    fs.writeFileSync(path.join(src, 'sub', 'n\u00e4me \u00e9 \u4e2d.txt'), 'unicode name');
    fs.writeFileSync(path.join(src, 'sub', 'deep', 'x.json'), '{"a":1}');
    const zipFile = path.join(tmp, 'out.zip');
    const n = await pack.zipFolder(src, zipFile, 'JDVector-0.0.0-kit');
    assert.equal(n, 5, 'files written (folders do not count)');
    const entries = readZip(fs.readFileSync(zipFile));
    const byName = new Map(entries.map((e) => [e.name, e]));
    assert.deepEqual([...byName.keys()].sort(), [
      'JDVector-0.0.0-kit/', 'JDVector-0.0.0-kit/a.txt', 'JDVector-0.0.0-kit/empty-dir/', 'JDVector-0.0.0-kit/empty.txt', 'JDVector-0.0.0-kit/noise.bin',
      'JDVector-0.0.0-kit/sub/', 'JDVector-0.0.0-kit/sub/deep/', 'JDVector-0.0.0-kit/sub/deep/x.json', 'JDVector-0.0.0-kit/sub/n\u00e4me \u00e9 \u4e2d.txt',
    ].sort());
    assert.ok(entries.every((e) => e.name.startsWith('JDVector-0.0.0-kit/')), 'everything sits in one top folder');
    for (const e of entries) {
      assert.equal(e.flags & 0x0800, 0x0800, `UTF-8 name flag: ${e.name}`);
      if (e.name.endsWith('/')) assert.equal(e.usize, 0);
      else {
        assert.equal(e.content.length, e.usize, `size: ${e.name}`);
        assert.equal(zlib.crc32(e.content), e.crc, `crc32: ${e.name}`);
      }
    }
    assert.ok(byName.get('JDVector-0.0.0-kit/a.txt').content.equals(text));
    assert.equal(byName.get('JDVector-0.0.0-kit/a.txt').method, 8, 'compressible data is deflated');
    assert.ok(byName.get('JDVector-0.0.0-kit/noise.bin').content.equals(noise));
    assert.equal(byName.get('JDVector-0.0.0-kit/noise.bin').method, 0, 'incompressible data is stored');
    assert.equal(byName.get('JDVector-0.0.0-kit/empty.txt').usize, 0);
    assert.equal(byName.get('JDVector-0.0.0-kit/sub/n\u00e4me \u00e9 \u4e2d.txt').content.toString('utf8'), 'unicode name');
    // an independent reader (Python's zipfile) agrees, when Python is installed
    const py = spawnSync('python3', ['-I', '-c', 'import sys, zipfile\nz = zipfile.ZipFile(sys.argv[1])\nbad = z.testzip()\nprint("ok" if bad is None else "bad:" + bad, len(z.namelist()))', zipFile], { encoding: 'utf8' });
    if (py.status === 0) assert.equal(py.stdout.trim(), 'ok 9', 'python zipfile reads the archive and every CRC matches');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('serveDist (the static server for browser tests): files, types, 404, and no way out of the folder', async () => {
  const { serveDist } = await import('../tools/serve.mjs');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jdv-serve-'));
  const root = path.join(tmp, 'dist');
  fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'dist-evil'));
  fs.writeFileSync(path.join(root, 'index.html'), '<title>x</title>');
  fs.writeFileSync(path.join(root, 'app.js'), 'export {}');
  fs.writeFileSync(path.join(root, 'sub', 'a.svg'), '<svg/>');
  fs.writeFileSync(path.join(tmp, 'secret.txt'), 'secret');
  fs.writeFileSync(path.join(tmp, 'dist-evil', 'secret.txt'), 'secret too');
  const s = await serveDist({ root, port: 0 });
  const get = (reqPath) => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: s.port, path: reqPath }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body }));
    }).on('error', reject);
  });
  try {
    assert.ok(s.port > 0 && s.url === `http://127.0.0.1:${s.port}/`, 'port 0 picked a free port');
    const home = await get('/');
    assert.equal(home.status, 200);
    assert.equal(home.body, '<title>x</title>');
    assert.equal(home.type, 'text/html; charset=utf-8');
    assert.equal((await get('/app.js')).type, 'text/javascript; charset=utf-8');
    assert.equal((await get('/sub/a.svg')).type, 'image/svg+xml');
    assert.equal((await get('/missing.js')).status, 404);
    assert.equal((await get('/sub')).status, 404, 'a folder is not a file');
    for (const evil of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/sub/../../secret.txt', '/%2e%2e/dist-evil/secret.txt', '/..%5csecret.txt', '/%', '/a%00b']) {
      const r = await get(evil);
      assert.equal(r.status, 404, `${evil} is refused`);
      assert.ok(!r.body.includes('secret'), `${evil} leaks nothing`);
    }
  } finally {
    await s.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ───────────────────────────── tools/Install-JDVector.ps1 ─────────────────────────────

const ps1 = readText('tools/Install-JDVector.ps1');
const ps1Code = ps1.split(/\r?\n/).filter((l) => !/^\s*#/.test(l)).join('\n');

test('installer script: pure ASCII, Windows PowerShell 5.1 syntax only', () => {
  assert.ok(!/[^\x00-\x7f]/.test(ps1), 'non-ASCII character in the script (PowerShell 5.1 reads a BOM-less file as ANSI)');
  for (const [re, what] of [[/\?\?/, '??'], [/\?\./, '?.'], [/\?\[/, '?['], [/&&/, '&&'], [/\|\|/, '||'], [/-Parallel\b/, '-Parallel'], [/\$IsWindows\b/, '$IsWindows'], [/\bnew\(\)/, '.new()'], [/\s\?\s[^\n]*\s:\s/, 'ternary']]) {
    assert.ok(!re.test(ps1Code), `PowerShell 7-only syntax: ${what}`);
  }
});

const PWSH = process.env.JDV_PWSH || ['/opt/pwsh/pwsh', '/usr/bin/pwsh', '/usr/local/bin/pwsh'].find((p) => fs.existsSync(p));
test('installer script parses (PowerShell language parser)', { skip: !PWSH && 'no PowerShell here (install it at /opt/pwsh/pwsh or set JDV_PWSH)' }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jdv-ps-'));
  try {
    const parser = path.join(tmp, 'parse.ps1');
    fs.writeFileSync(parser, 'param([string]$Path)\n$tokens = $null\n$errors = $null\n[void][System.Management.Automation.Language.Parser]::ParseFile($Path, [ref]$tokens, [ref]$errors)\nif ($errors.Count -gt 0) { foreach ($e in $errors) { [Console]::Error.WriteLine("line " + $e.Extent.StartLineNumber + ": " + $e.Message) }; exit 1 }\nWrite-Output "parsed"\n');
    const r = spawnSync(PWSH, ['-NoProfile', '-NonInteractive', '-File', parser, '-Path', path.join(ROOT, 'tools/Install-JDVector.ps1')], { encoding: 'utf8', env: { ...process.env, DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: '1' } });
    assert.equal(r.status, 0, `PowerShell parse errors: ${r.stderr || r.stdout}`);
    assert.match(r.stdout, /parsed/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('installer script: keeps JD PDF\'s safety (kit check, JDCAD and Electron check, refuses while running, nothing deleted, log ends with done)', () => {
  assert.match(ps1Code, /foreach \(\$f in 'app\.asar', 'patch-exe\.cjs', 'jdvector\.ico', 'version\.txt'\)/);
  assert.match(ps1Code, /Get-Process -Name 'JD Vector' -ErrorAction SilentlyContinue\) \{ throw 'JD Vector is open/);
  assert.match(ps1Code, /JDCAD is not installed at/);
  assert.match(ps1Code, /JDCAD runs Electron \$have but this JD Vector needs \$want/);
  assert.match(ps1Code, /Join-Path \$Jdcad 'version'/);
  assert.match(ps1Code, /Join-Path \$env:LOCALAPPDATA 'Programs\\JD Vector'/);
  assert.match(ps1Code, /\$Dest \+ '\.previous-' \+ \(Get-Date -Format 'yyyyMMdd-HHmmss'\)/);
  assert.match(ps1Code, /Move-Item -LiteralPath \$Dest -Destination \$old/);
  assert.match(ps1Code, /\$env:ELECTRON_RUN_AS_NODE = '1'/);
  assert.match(ps1Code, /finally \{\s*Remove-Item Env:\\ELECTRON_RUN_AS_NODE/);
  assert.match(ps1Code, /'JD Vector\.lnk'/);
  assert.match(ps1Code, /GetFolderPath\('Desktop'\)/);
  assert.match(ps1Code, /GetFolderPath\('Programs'\)/);
  assert.match(ps1Code, /JDVector-new-/);
  // "nothing is deleted": the only Remove-Item is the environment variable
  const removals = ps1Code.split('\n').filter((l) => /\bRemove-Item\b/.test(l));
  assert.ok(removals.every((l) => /Env:\\ELECTRON_RUN_AS_NODE/.test(l)), `Remove-Item on something else: ${removals.join(' | ')}`);
  // the log: every Say is also written to install.log, and "done" is the last message of a good run
  assert.match(ps1Code, /\$script:LogFile = Join-Path \$Kit 'install\.log'/);
  assert.match(ps1Code, /AppendAllText\(\$script:LogFile/);
  assert.match(ps1Code, /Say 'done'\s*\n\s*exit 0\s*\n\s*\} catch \{\s*\n\s*Say "STOPPED: /);
  assert.match(ps1Code, /\n\s*exit 1\s*\n\}\s*$/);
  const says = ps1Code.split('\n').filter((l) => /^\s*Say 'done'/.test(l));
  assert.equal(says.length, 1, 'one done');
});

test('installer script: .jdv opens in JD Vector by default; .svg and .dxf only get "Open with" (their default is never touched)', () => {
  assert.match(ps1Code, /\$progId = 'JDVector\.Drawing'/);
  assert.match(ps1Code, /\$jdvKey = 'HKCU:\\Software\\Classes\\\.jdv'/);
  assert.match(ps1Code, /Set-ItemProperty -Path \$jdvKey -Name '\(default\)' -Value \$progId/);
  assert.match(ps1Code, /Set-ItemProperty -Path "\$prog\\DefaultIcon" -Name '\(default\)' -Value "\$ico,0"/);
  assert.match(ps1Code, /foreach \(\$ext in '\.jdv', '\.svg', '\.dxf'\) \{\s*\n\s*\$owp = "HKCU:\\Software\\Classes\\\$ext\\OpenWithProgids"/);
  assert.match(ps1Code, /Set-ItemProperty -Path "\$app\\SupportedTypes" -Name \$ext/);
  assert.match(ps1Code, /JDVector\.PreviousDefault/, 'a program that owned .jdv before is remembered, not overwritten silently');
  // every default value that is written belongs to JD Vector's own keys, never to .svg / .dxf / anything machine-wide
  for (const line of ps1Code.split('\n').filter((l) => /Set-ItemProperty/.test(l) && /'\(default\)'/.test(l))) {
    assert.match(line, /-Path\s+"?\$(app|prog|jdvKey)\b/, `a (default) value outside JD Vector's keys: ${line.trim()}`);
  }
  assert.ok(!/HKLM|HKEY_LOCAL_MACHINE|HKCR:/i.test(ps1), 'current user only');
  assert.ok(ps1.split('\n').filter((l) => /UserChoice/.test(l)).every((l) => /^\s*#/.test(l)), 'UserChoice is only ever mentioned in a comment');
  assert.ok(!/\.(svg|dxf)['"]?\s*-Value\s+\$progId/.test(ps1Code), 'no direct default for .svg / .dxf');
  assert.ok(!/Remove-ItemProperty|Clear-ItemProperty/.test(ps1Code), 'registry values are never removed');
});

test('installer script and kit builder agree on the kit\'s files and on the name', () => {
  const packSrc = readText('tools/pack-win.mjs');
  for (const f of ['app.asar', 'jdvector.ico', 'patch-exe.cjs', 'THIRD-PARTY-NOTICES.txt', 'Install-JDVector.ps1', 'version.txt']) assert.ok(packSrc.includes(`'${f}'`) || packSrc.includes(f), `pack-win.mjs puts ${f} in the kit`);
  assert.match(packSrc, /JDVector-\$\{pkg\.version\}-kit/);
  assert.match(packSrc, /\$\{pkg\.version\}\\n\$\{electronVersion \|\| ''\}\\n/, 'version.txt: line 1 the version, line 2 the Electron version');
  assert.match(packSrc, /name: 'JD Vector'/);
  assert.match(packSrc, /executableName: 'JD Vector'/);
  assert.match(packSrc, /KEEP = \['\/package\.json', '\/electron', '\/dist', '\/assets'\]/);
  const patch = readText('tools/patch-exe.mjs');
  assert.match(patch, /productName = 'JD Vector'/);
  assert.match(patch, /OriginalFilename: `\$\{productName\}\.exe`/);
  assert.ok(fs.existsSync(path.join(ROOT, 'tools/Install-JDVector.ps1')));
});

test('run_all.sh stops browsers by exact name only and runs every check', () => {
  const sh = readText('e2e/run_all.sh').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  assert.match(sh, /pkill -x chrome/);
  assert.match(sh, /pkill -x electron/);
  assert.ok(!/pkill\s+-f|killall/.test(sh), 'never pkill -f');
  assert.match(sh, /run unit node --test/);
  assert.match(sh, /run smoke node e2e\/smoke\.mjs/);
  assert.match(sh, /xvfb-run -a node e2e\/electron\.mjs/);
  assert.match(sh, /scratch\/e2e_summary\.txt/);
  assert.match(sh, /exit \$fail/);
});
