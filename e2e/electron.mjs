// Real Electron (the same 44.5.1 runtime as the installed JDCAD) under xvfb-run: the window boots from app://jdvector,
// the bridge works (prefs, recent, autosave, clipboard, files through stubbed dialogs), files dropped on the window are read
// from their real path (webUtils.getPathForFile), Ctrl+C / Ctrl+V go through the desktop's system clipboard, a second launch
// hands its files to the running window, the close flow asks Save / Don't Save / Cancel. A throw-away profile (JDVECTOR_USER_DATA) and HOME
// keep it away from any real settings; every Electron process is ended with SIGKILL at the end.
//   xvfb-run -a node e2e/electron.mjs        (needs: node build.mjs; node node_modules/electron/install.js)
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, check, noErrors, SHOTS } from './lib.mjs';
import { browserHost, JDV_FILTER, SVG_FILTER, OPEN_FILTERS, safeAutosaveName } from '../src/host.js';
import { createDoc } from '../src/core/doc/model.js';
import { serializeDoc } from '../src/core/io/jdv.js';

const require = createRequire(import.meta.url);
const { _electron: electron } = require('/opt/npm-tools/node_modules/playwright');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const ELECTRON_BIN = path.join(ROOT, 'node_modules/electron/dist/electron');
if (!fs.existsSync(path.join(ROOT, 'dist/index.html'))) throw new Error('dist/ is missing: run "node build.mjs" first');
if (!fs.existsSync(ELECTRON_BIN)) throw new Error('the Electron binary is missing: run "node node_modules/electron/install.js"');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jdvector-e2e-'));
const home = path.join(tmp, 'home');
const userData = path.join(tmp, 'userData');
fs.mkdirSync(home);
const env = { ...process.env, HOME: home, JDVECTOR_USER_DATA: userData };

// A copy of dist/ whose page also records every file the shell asks it to open (window.__opened), from the very first
// line of the page: JDVECTOR_DIST_DIR points the shell at it (a test override, honoured by unpackaged runs only).
const distCopy = path.join(tmp, 'dist');
fs.cpSync(path.join(ROOT, 'dist'), distCopy, { recursive: true });
const SPY = `window.__opened = []; let api; Object.defineProperty(window, 'jdvector', { configurable: true, get() { return api; }, set(v) { api = v; if (v && typeof v.openPath === 'function') { const orig = v.openPath; v.openPath = function (...a) { window.__opened.push(a[0]); return orig.apply(this, a); }; } } });`;
const indexPath = path.join(distCopy, 'index.html');
const html = fs.readFileSync(indexPath, 'utf8');
if (!html.includes('<script type="module" src="app.js"></script>')) throw new Error('dist/index.html has no app.js script tag to put the spy before');
fs.writeFileSync(indexPath, html.replace('<script type="module" src="app.js"></script>', `<script>${SPY}</script>\n<script type="module" src="app.js"></script>`));
env.JDVECTOR_DIST_DIR = distCopy;

const procs = new Set();
const watchdog = setTimeout(() => {
  console.error('FAIL: e2e/electron.mjs ran longer than 240 s');
  for (const p of procs) try { p.kill('SIGKILL'); } catch { /* gone */ }
  process.exit(1);
}, 240000);

async function launchApp(args = []) {
  const app = await electron.launch({ executablePath: ELECTRON_BIN, args: [ROOT, '--no-sandbox', ...args], env, timeout: 60000 });
  const proc = app.process();
  procs.add(proc);
  const exited = new Promise((resolve) => proc.once('exit', (code) => resolve(code)));
  const win = await app.firstWindow();
  await win.waitForFunction(() => !!window.jdvector, null, { timeout: 40000 });
  return { app, proc, win, exited };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`timed out waiting for ${what}`)), ms))]);

/** Answers the shell's message boxes (and records what they said) from inside the main process. */
const stubMessageBox = (app, response) => app.evaluate(({ dialog }, r) => {
  globalThis.__boxes ??= [];
  globalThis.__boxResponse = r;
  dialog.showMessageBox = async (_win, o) => { globalThis.__boxes.push(o); return { response: globalThis.__boxResponse, checkboxChecked: false }; };
}, response);
const boxes = (app) => app.evaluate(() => globalThis.__boxes || []);
const closeWindow = (app) => app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; if (w) w.close(); }).catch(() => {});
const windowCount = (app) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
const nativeTitle = (app) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getTitle());

try {
  // ═════════ A: boot, bridge, hand-off, close flow ═════════
  const first = path.join(tmp, 'first.jdv');
  fs.writeFileSync(first, '{"format":"jdvector","version":1}\n');
  const A = await launchApp([first]);
  const { app, win } = A;

  // the page names the window after the drawing in it ("<name> - AlmostVector"); the file on the command line is not a drawing, so it stays Untitled
  const t0 = Date.now();
  while ((await nativeTitle(app)) !== 'Untitled - AlmostVector' && Date.now() - t0 < 8000) await sleep(50);
  check((await nativeTitle(app)) === 'Untitled - AlmostVector', `the window is titled by the page: "Untitled - AlmostVector" (${await nativeTitle(app)})`);
  check(win.url() === 'app://jdvector/index.html', `page comes from app://jdvector/ (${win.url()})`);
  check(await win.evaluate(() => !!window.jdvectorHost), 'desktop bridge window.jdvectorHost present');
  const bridgeKeys = await win.evaluate(() => Object.keys(window.jdvectorHost).sort());
  const wantKeys = Object.keys(browserHost).filter((k) => k !== 'isDesktop').sort();
  check(JSON.stringify(bridgeKeys) === JSON.stringify(wantKeys), `bridge and browser fallback have the same ${wantKeys.length} methods`);
  check(await win.evaluate(() => window.jdvector.workspace && document.querySelectorAll('.jdv-root').length === 1), '.jdv-root mounted, window.jdvector present');
  check((await win.evaluate(() => window.__opened)).join('|') === first, `the file on the command line reached the page (${first})`);

  // boot again with the listeners in place: nothing may be logged to the console
  const errors = [];
  win.on('pageerror', (e) => errors.push(String(e.stack || e)));
  win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await win.reload();
  await win.waitForFunction(() => !!window.jdvector, null, { timeout: 40000 });

  // app info
  const info = await win.evaluate(() => window.jdvectorHost.appInfo());
  check(info.version === pkg.version && info.electron === '44.5.1' && info.platform === process.platform, `appInfo: ${info.version}, electron ${info.electron}, ${info.platform}`);
  check(info.userData === userData && info.isPackaged === false, 'appInfo: userData is the test profile, unpackaged');

  // prefs
  const prefs = await win.evaluate(async () => {
    const h = window.jdvectorHost;
    const before = await h.getPrefs();
    await h.setPrefs({ jdvector: { lastDir: '/tmp' }, n: 7 });
    return { before, after: await h.getPrefs() };
  });
  check(Object.keys(prefs.before).length === 0 && prefs.after.n === 7 && prefs.after.jdvector.lastDir === '/tmp', 'prefs round trip (empty at first, then what was set)');
  check(JSON.parse(fs.readFileSync(path.join(userData, 'prefs.json'), 'utf8')).n === 7, 'prefs.json on disk');

  // recent: newest first, 15 at most, missing files dropped, clear
  const many = [];
  for (let i = 1; i <= 17; i++) {
    const f = path.join(tmp, `r${String(i).padStart(2, '0')}.jdv`);
    fs.writeFileSync(f, '{}');
    many.push(f);
  }
  const recent = await win.evaluate(async (files) => {
    const h = window.jdvectorHost;
    for (const f of files) await h.addRecent(f);
    await h.addRecent(files[3]); // again: moves to the front, no duplicate
    const list = await h.getRecent();
    await h.addRecent('relative.jdv'); // not absolute: ignored
    const ignored = (await h.getRecent()).length;
    await h.clearRecent();
    return { list, ignored, cleared: await h.getRecent() };
  }, many);
  check(recent.list.length === 15 && recent.list[0].path === many[3] && recent.list[1].path === many[16] && recent.list.filter((e) => e.path === many[3]).length === 1, 'recent: newest first, moved to front, 15 at most');
  check(recent.list[0].name === 'r04.jdv' && recent.ignored === 15 && recent.cleared.length === 0, 'recent: names, relative path ignored, clear');
  fs.rmSync(many[16]);
  await win.evaluate((f) => window.jdvectorHost.addRecent(f), many[0]);
  await win.evaluate((f) => window.jdvectorHost.addRecent(f), many[16]);
  check((await win.evaluate(() => window.jdvectorHost.getRecent())).map((e) => e.name).join() === 'r01.jdv', 'recent: a file that is gone is left out');
  await win.evaluate(() => window.jdvectorHost.clearRecent());

  // autosave: write -> list -> read -> clear
  const auto = await win.evaluate(async () => {
    const h = window.jdvectorHost;
    const text1 = '{"format":"jdvector","version":1}\né中 \u{1F600}';
    const w1 = await h.autosaveWrite({ name: 'M-101 / Level 1.jdv', data: text1 });
    await new Promise((r) => setTimeout(r, 60));
    const w2 = await h.autosaveWrite({ name: 'CON', data: 'second' });
    const w3 = await h.autosaveWrite({ name: 'M-101 / Level 1.jdv', data: text1 + ' again' }); // replaces the first
    const list = await h.autosaveList();
    const read1 = await h.autosaveRead(w1.name);
    const readAgain = await h.autosaveRead('M-101 / Level 1'); // any spelling that makes the same safe name
    const missing = await h.autosaveRead('never-written');
    const err = await h.autosaveWrite({ name: 'x', data: 5 }).then(() => null, (e) => e.message);
    await h.autosaveClear(w1.name);
    await h.autosaveClear('never-written'); // clearing nothing is fine
    const afterOne = await h.autosaveList();
    await h.autosaveClear(w2.name);
    return { text1, w1, w2, w3, list, read1, readAgain, missing, err, afterOne, end: await h.autosaveList() };
  });
  check(auto.w1.name === 'M-101 - Level 1' && auto.w2.name === '_CON', `autosave: names made safe (${auto.w1.name}, ${auto.w2.name})`);
  check(auto.w1.path === path.join(userData, 'autosave', 'M-101 - Level 1.jdv') && auto.w1.size === Buffer.byteLength(auto.text1), 'autosave: file is userData/autosave/<name>.jdv, size in bytes');
  check(auto.list.length === 2 && auto.list[0].name === 'M-101 - Level 1' && auto.list[1].name === '_CON' && auto.list[0].time >= auto.list[1].time, 'autosave list: newest first (the rewritten one)');
  check(auto.list.every((e) => e.path && e.time > 0 && e.size > 0), 'autosave list: {name, path, time, size}');
  check(auto.read1 === auto.text1 + ' again' && auto.readAgain === auto.read1, 'autosave read: UTF-8 text intact, the last write wins');
  check(auto.missing === null, 'autosave read of a name never written: null');
  check(/data must be a string/.test(auto.err), `autosave write of a non-string is refused (${auto.err})`);
  check(auto.afterOne.length === 1 && auto.afterOne[0].name === '_CON' && auto.end.length === 0, 'autosave clear removes one file, list is empty at the end');
  check(auto.list.every((e) => safeAutosaveName(e.name) === e.name), 'autosave: names from the shell are what src/host.js makes safe too');
  check(fs.readdirSync(path.join(userData, 'autosave')).length === 0, 'autosave folder is empty (no .tmp leftovers)');

  // clipboard: text + svg in one write, and back
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><path d="M0 0L10 10"/></svg>';
  const clip = await win.evaluate(async (svgText) => {
    const h = window.jdvectorHost;
    const out = {};
    out.ok = await h.clipboardWrite({ text: 'plain words', svg: svgText });
    out.both = await h.clipboardRead();
    await h.clipboardWrite({ text: 'only text é中' });
    out.textOnly = await h.clipboardRead();
    await h.clipboardWrite({ svg: svgText });
    out.svgOnly = await h.clipboardRead();
    const big = `<svg xmlns="http://www.w3.org/2000/svg">${'<path d="M0 0L1 1"/>'.repeat(40000)}</svg>`;
    await h.clipboardWrite({ text: 'big', svg: big });
    out.bigSame = (await h.clipboardRead()).svg === big;
    out.bad = await h.clipboardWrite({ text: 5 }).then(() => null, (e) => e.message);
    return out;
  }, svg);
  check(clip.ok === true && clip.both.text === 'plain words' && clip.both.svg === svg, 'clipboard: write text + svg, read gives both');
  check(clip.textOnly.text === 'only text é中' && clip.textOnly.svg === null, 'clipboard: text alone leaves svg null (and UTF-8 intact)');
  check(clip.svgOnly.svg === svg && clip.svgOnly.text === svg, 'clipboard: an svg alone also pastes as text (its source)');
  check(clip.bigSame === true, 'clipboard: an 800 KB svg round trips');
  check(/text must be a string/.test(clip.bad), `clipboard: non-string text refused (${clip.bad})`);

  // files through the dialogs (answered from the main process): export, write, read, import
  const out1 = path.join(tmp, 'exported.jdv');
  const out2 = path.join(tmp, 'exported.bin');
  await app.evaluate(({ dialog }, o) => {
    globalThis.__dialogs = [];
    globalThis.__savePath = o.save;
    globalThis.__openPaths = [];
    dialog.showSaveDialog = async (_w, opts) => { globalThis.__dialogs.push({ kind: 'save', opts }); return globalThis.__savePath ? { canceled: false, filePath: globalThis.__savePath } : { canceled: true }; };
    dialog.showOpenDialog = async (_w, opts) => { globalThis.__dialogs.push({ kind: 'open', opts }); return globalThis.__openPaths.length ? { canceled: false, filePaths: globalThis.__openPaths } : { canceled: true, filePaths: [] }; };
  }, { save: out1 });
  const setDialogs = (o) => app.evaluate((_m, v) => { globalThis.__savePath = v.save; globalThis.__openPaths = v.open; }, o);
  const dialogs = () => app.evaluate(() => globalThis.__dialogs);
  const files = await win.evaluate(async ({ JDV, SVG, OPEN }) => {
    const h = window.jdvectorHost;
    const out = {};
    out.exported = await h.exportFile({ defaultName: 'part one.jdv', data: '{"a":"é"}\n', filters: [JDV] });
    out.cancelled = null;
    return { ...out, JDV, SVG, OPEN };
  }, { JDV: JDV_FILTER, SVG: SVG_FILTER, OPEN: OPEN_FILTERS });
  check(files.exported === out1 && fs.readFileSync(out1, 'utf8') === '{"a":"é"}\n', 'exportFile (string): Save As answer is written as UTF-8 and returned');
  let d = await dialogs();
  check(d[0].kind === 'save' && d[0].opts.defaultPath === path.join('/tmp', 'part one.jdv') && JSON.stringify(d[0].opts.filters) === JSON.stringify([JDV_FILTER]), 'Save As starts in prefs.jdvector.lastDir with the page\'s filters');
  await setDialogs({ save: out2, open: [] });
  const bytes = [0, 1, 2, 254, 255, 10, 13];
  const f2 = await win.evaluate(async (b) => {
    const h = window.jdvectorHost;
    const outp = {};
    outp.path = await h.exportFile({ defaultName: 'drawing', data: new Uint8Array(b), filters: [{ name: 'Weird', extensions: ['a b', '*.bin', 5] }, null, { name: 'x' }] });
    outp.bad = await h.exportFile({ defaultName: 'x', data: 12 }).then(() => null, (e) => e.message);
    return outp;
  }, bytes);
  check(f2.path === out2 && [...fs.readFileSync(out2)].join() === bytes.join(), 'exportFile (bytes): binary data written intact');
  check(/data must be a string or bytes/.test(f2.bad), `exportFile: refuses other data (${f2.bad})`);
  d = await dialogs();
  const lastSave = d.filter((x) => x.kind === 'save').pop();
  check(JSON.stringify(lastSave.opts.filters) === JSON.stringify([{ name: 'Weird', extensions: ['bin'] }]) && lastSave.opts.defaultPath === path.join('/tmp', 'drawing'), 'dialog filters are cleaned up (only usable extensions reach the dialog)');
  await setDialogs({ save: null, open: [] });
  check((await win.evaluate(() => window.jdvectorHost.exportFile({ defaultName: 'x.jdv', data: 'x' }))) === null, 'exportFile: Cancel in Save As -> null');

  const third = path.join(tmp, 'third.svg');
  fs.writeFileSync(third, '<svg xmlns="http://www.w3.org/2000/svg"/>');
  const rw = await win.evaluate(async ({ p, q }) => {
    const h = window.jdvectorHost;
    const o = {};
    o.write = await h.writeFile({ path: q, data: 'one' });
    o.refused = await h.writeFile({ path: q, data: 'two' }).then(() => null, (e) => e.message);
    o.overwrite = await h.writeFile({ path: q, data: new Uint8Array([51, 52]), overwrite: true });
    o.rel = await h.writeFile({ path: 'rel.jdv', data: 'x' }).then(() => null, (e) => e.message);
    const r = await h.readFile(p);
    o.read = { path: r.path, name: r.name, type: Object.prototype.toString.call(r.bytes), text: new TextDecoder().decode(r.bytes) };
    o.readRel = await h.readFile('nope.svg').then(() => null, (e) => e.message);
    o.readDir = await h.readFile(q.replace(/[^/]+$/, '')).then(() => null, (e) => e.message);
    o.readGone = await h.readFile(q + '.gone').then(() => null, (e) => e.message);
    return o;
  }, { p: third, q: path.join(tmp, 'saved.jdv') });
  check(rw.write.size === 3 && rw.overwrite.size === 2 && fs.readFileSync(path.join(tmp, 'saved.jdv'), 'utf8') === '34', 'writeFile: writes, replaces only with overwrite: true');
  check(/already exists/.test(rw.refused) && /absolute path required/.test(rw.rel), `writeFile: refusals say why (${rw.refused} / ${rw.rel})`);
  check(rw.read.path === third && rw.read.name === 'third.svg' && rw.read.type === '[object Uint8Array]' && rw.read.text.startsWith('<svg'), 'readFile: {path, name, bytes: Uint8Array}');
  check(/absolute path required/.test(rw.readRel) && /not a file/.test(rw.readDir) && /ENOENT/.test(rw.readGone), `readFile: errors are clean (${rw.readRel} / ${rw.readDir} / ${rw.readGone})`);
  check(fs.readdirSync(tmp).filter((n) => n.endsWith('.tmp')).length === 0, 'no .tmp files left by atomic writes');

  await setDialogs({ save: null, open: [first] });
  const imp1 = await win.evaluate((open) => window.jdvectorHost.importFile({ filters: open }).then((r) => r && { path: r.path, name: r.name, n: r.bytes.length }), OPEN_FILTERS);
  check(imp1 && imp1.path === first && imp1.name === 'first.jdv' && imp1.n === fs.statSync(first).size, 'importFile: one file -> {path, name, bytes}');
  await setDialogs({ save: null, open: [first, third] });
  const imp2 = await win.evaluate(() => window.jdvectorHost.importFile({ multi: true, binary: true }).then((r) => r.map((f) => f.name)));
  check(imp2.join() === 'first.jdv,third.svg', 'importFile multi: an array of files');
  d = await dialogs();
  const lastOpen = d.filter((x) => x.kind === 'open').pop();
  check(lastOpen.opts.properties.includes('multiSelections') && JSON.stringify(lastOpen.opts.filters) === JSON.stringify([{ name: 'All files', extensions: ['*'] }]), 'import dialog: multi selection, All files when the page gives no filters');
  const firstOpen = d.filter((x) => x.kind === 'open')[0];
  check(JSON.stringify(firstOpen.opts.filters) === JSON.stringify(OPEN_FILTERS) && firstOpen.opts.filters[0].extensions.join() === 'jdv,svg,dxf', 'import dialog: OPEN_FILTERS, all drawings first (jdv, svg, dxf)');
  await setDialogs({ save: null, open: [] });
  check((await win.evaluate(() => window.jdvectorHost.importFile({}))) === null, 'importFile: Cancel -> null');

  // dropping files on the window: Electron has no File.path, so the bridge asks webUtils.getPathForFile. A File that came from the disk
  // (an <input type=file> filled through the real file chooser machinery) knows its path; one made in the page does not.
  const dropJdv = path.join(tmp, 'dropped plate.jdv');
  const dropSvg = path.join(tmp, 'dropped duct.svg');
  fs.writeFileSync(dropJdv, serializeDoc(createDoc({ w: 7, h: 3, name: 'Dropped plate' })));
  fs.writeFileSync(dropSvg, '<svg xmlns="http://www.w3.org/2000/svg" width="4in" height="2in" viewBox="0 0 4 2"><rect x="0.5" y="0.5" width="3" height="1" fill="none" stroke="#000" stroke-width="0.02"/></svg>');
  await win.evaluate(() => {
    const input = document.createElement('input');
    input.type = 'file';
    input.id = 'pick-files';
    input.multiple = true;
    input.style.display = 'none';
    document.body.append(input);
  });
  await win.setInputFiles('#pick-files', [dropJdv, dropSvg]);
  const known = await win.evaluate(() => {
    const [a, b] = document.getElementById('pick-files').files;
    const host = window.jdvectorHost;
    return { names: [a.name, b.name], paths: [host.pathForFile(a), host.pathForFile(b)], made: host.pathForFile(new File(['x'], 'made.svg')), notAFile: host.pathForFile({ name: 'x' }), nothing: host.pathForFile(null) };
  });
  check(known.names.join() === 'dropped plate.jdv,dropped duct.svg' && known.paths[0] === dropJdv && known.paths[1] === dropSvg, `pathForFile: a File from the disk gives its full path (${known.paths.join(' | ')})`);
  check(known.made === null && known.notAFile === null && known.nothing === null, 'pathForFile: a File made in the page, something that is not a File, and nothing all give null (no throw)');
  // the same Files in a real drop event on the window (Chromium builds the DataTransfer from them; the browser cannot start an OS drag)
  const dropOnWindow = (index) => win.evaluate((i) => {
    const file = document.getElementById('pick-files').files[i];
    const data = new DataTransfer();
    data.items.add(file);
    const root = document.querySelector('.jdv-root');
    root.dispatchEvent(new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true }));
    const marked = root.classList.contains('drop');
    root.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
    return marked;
  }, index);
  const waitFor = async (fn, what, ms = 8000) => {
    const t1 = Date.now();
    for (;;) {
      const v = await win.evaluate(fn);
      if (v) return v;
      if (Date.now() - t1 > ms) throw new Error(`FAIL: timed out waiting for ${what}`);
      await sleep(50);
    }
  };
  check((await dropOnWindow(0)) === true, 'a drag with a file over the window marks it as a drop target');
  const dropped1 = await waitFor(() => (window.jdvector.app.file.path ? { path: window.jdvector.app.file.path, w: window.jdvector.session.doc.artboards[0].w, name: window.jdvector.session.doc.artboards[0].name } : null), 'the dropped .jdv to open');
  check(dropped1.path === dropJdv && dropped1.w === 7 && dropped1.name === 'Dropped plate', `a dropped .jdv opens with its real path, so Save writes back to it (${dropped1.path})`);
  check((await win.evaluate(() => window.jdvectorHost.getRecent())).map((e) => e.path).includes(dropJdv), 'and it is in the recent list (the path went through the bridge)');
  check(!(await win.evaluate(() => document.querySelector('.jdv-root').classList.contains('drop'))), 'the drop marking is gone once the file is dropped');
  await dropOnWindow(1);
  const dropped2 = await waitFor(() => {
    const doc = window.jdvector.session.doc;
    return window.jdvector.app.file.path === null && doc.artboards[0].w === 4 && doc.artboards[0].h === 2 ? { items: doc.layers.reduce((n, l) => n + l.items.length, 0), title: window.jdvector.app.title() } : null;
  }, 'the dropped .svg to open');
  check(dropped2.items >= 1 && /dropped duct/.test(dropped2.title), `a dropped .svg opens as a new unsaved drawing, 4" x 2", from the bytes of the real file (${dropped2.title})`);
  await win.evaluate(() => document.getElementById('pick-files').remove());

  // Copy and Paste with the real keys through the real system clipboard of the desktop: our own SVG (the exact items travel inside it),
  // and a drawing another program put there (it is read like a placed SVG: the circle stays a circle)
  const poll = async (fn, what, ms = 8000) => {
    const t1 = Date.now();
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() - t1 > ms) throw new Error(`FAIL: timed out waiting for ${what}`);
      await sleep(50);
    }
  };
  const itemCount = () => win.evaluate(() => window.jdvector.session.doc.layers.reduce((n, l) => n + l.items.length, 0));
  const startItems = await itemCount();
  await win.keyboard.press('Control+a');
  await win.keyboard.press('Control+c');
  const copiedSvg = await poll(async () => {
    const got = await win.evaluate(() => window.jdvectorHost.clipboardRead());
    return got.svg && got.svg.includes('<metadata id="jdvector-items">') ? got : null;
  }, 'Ctrl+C to reach the system clipboard');
  check(/<svg\b/.test(copiedSvg.svg) && copiedSvg.text === copiedSvg.svg && /<(rect|path)\b/.test(copiedSvg.svg), 'Ctrl+C: the system clipboard holds the selection as an SVG drawing (also as text), with the exact items inside');
  await win.keyboard.press('Control+v');
  await poll(async () => (await itemCount()) === startItems + 1, `Ctrl+V (${startItems + 1} items)`);
  check((await itemCount()) === startItems + 1 && (await win.evaluate(() => window.jdvector.session.undoLabel())) === 'Paste', 'Ctrl+V pastes the copy back from the system clipboard: one more object, one undo step "Paste"');
  const foreignSvg = '<svg xmlns="http://www.w3.org/2000/svg" width="3in" height="3in" viewBox="0 0 3 3"><circle cx="1.5" cy="1.5" r="1" fill="#ff0000"/></svg>';
  await win.evaluate((s) => window.jdvectorHost.clipboardWrite({ svg: s }), foreignSvg);
  await win.keyboard.press('Control+v');
  await poll(async () => (await itemCount()) === startItems + 2, `the paste of the other program's SVG (${startItems + 2} items)`);
  const circle = await win.evaluate(() => {
    const s = window.jdvector.session;
    const id = [...s.selection.items][0];
    const find = (items) => items.map((it) => (it.id === id ? it : it.items ? find(it.items) : null)).flat().find(Boolean);
    const it = s.doc.layers.map((l) => find(l.items)).find(Boolean);
    const b = window.jdvector.app.selectionBounds();
    return { kinds: it.subpaths[0].segs.map((g) => g.k).join(''), size: [b[2] - b[0], b[3] - b[1]], fill: it.style.fill && it.style.fill.color, undo: s.undoLabel() };
  });
  check(circle.kinds === 'AA' && Math.abs(circle.size[0] - 2) < 1e-6 && Math.abs(circle.size[1] - 2) < 1e-6 && circle.fill === '#ff0000' && circle.undo === 'Paste', `Ctrl+V with another program's SVG on the clipboard: a circle of two true arcs (not curves), 2" across, red, one undo step "Paste" (${JSON.stringify(circle)})`);

  // window title and dirty flag
  await win.evaluate(() => window.jdvectorHost.setTitle('bracket.jdv - AlmostVector'));
  check((await nativeTitle(app)) === 'bracket.jdv - AlmostVector', 'setTitle changes the window title');
  await win.evaluate(() => window.jdvectorHost.setTitle(''));
  check((await nativeTitle(app)) === 'AlmostVector', 'setTitle with nothing falls back to AlmostVector');
  check((await win.evaluate(() => window.jdvectorHost.setDirty(true))) === undefined, 'setDirty answers');

  // a second launch ("Open with AlmostVector", double-click) hands its drawings to the running window
  const second = path.join(tmp, 'second.svg');
  const fourth = path.join(tmp, 'FOURTH.DXF');
  const notes = path.join(tmp, 'notes.txt');
  const code = await withTimeout(new Promise((resolve, reject) => {
    const p = spawn(ELECTRON_BIN, [ROOT, '--no-sandbox', second, notes, '--some-flag', fourth], { env, cwd: tmp, stdio: 'ignore' });
    procs.add(p);
    p.once('error', reject);
    p.once('exit', resolve);
  }), 60000, 'the second launch to hand over and exit');
  check(code === 0, `second launch exits at once (exit ${code})`);
  await win.waitForFunction(() => window.__opened.length >= 2, null, { timeout: 15000 });
  const opened = await win.evaluate(() => window.__opened);
  check(opened.join('|') === [second, fourth].join('|'), `second launch: .svg and .DXF handed to the page, .txt and flags skipped (${opened.join(' | ')})`);
  check((await windowCount(app)) === 1, 'still one window');

  // Help > About AlmostVector > Open-Source Licenses: the notices file the build wrote (dist/third-party-licenses.txt) is served by
  // app://jdvector/ like the page, and the box shows it whole
  await win.click('.jdv-menubtn:text-is("Help")');
  await win.waitForSelector('.jdv-menu');
  await sleep(60);
  await win.click('.jdv-menu [data-id="help.about"]');
  await win.waitForSelector('.jdv-about');
  const aboutText = await win.evaluate(() => document.querySelector('.jdv-about').textContent);
  check(aboutText.includes(`Version ${pkg.version}`) && aboutText.includes('Built with open-source libraries. The full list, with each license, is under Open-Source Licenses.'), `About in the desktop shell: Version ${pkg.version} and the line that points to the full list of libraries`);
  await win.click('.jdv-about button.jdv-btn');
  await win.waitForSelector('.jdv-licenses');
  const lic = await win.evaluate(() => ({
    title: [...document.querySelectorAll('.jdv-shade')].at(-1)?.querySelector('.jdv-dlg-head span')?.textContent,
    boxes: document.querySelectorAll('.jdv-shade').length,
    text: document.querySelector('.jdv-licenses').textContent,
    scrolls: document.querySelector('.jdv-licenses').scrollHeight > document.querySelector('.jdv-licenses').clientHeight + 20,
  }));
  const licFile = fs.readFileSync(path.join(ROOT, 'dist/third-party-licenses.txt'), 'utf8').trim();
  check(lic.title === 'OPEN-SOURCE LICENSES' && lic.boxes === 2, `the licenses open in a box of their own on top of About: "${lic.title}"`);
  check(lic.text === licFile && /\bimmer 11\./.test(lic.text) && lic.text.includes('Permission is hereby granted, free of charge'), `the box shows dist/third-party-licenses.txt whole through app://jdvector/ (${lic.text.length} characters, immer and the MIT text in it)`);
  check(lic.scrolls, 'and its text scrolls inside the box');
  await win.keyboard.press('Escape');
  await win.waitForFunction(() => document.querySelectorAll('.jdv-shade').length === 1, null, { timeout: 5000 });
  await win.keyboard.press('Escape');
  await win.waitForFunction(() => document.querySelectorAll('.jdv-shade').length === 0, null, { timeout: 5000 });

  console.log('shot', path.join(SHOTS, 'jdvector-electron.png'));
  await win.screenshot({ path: path.join(SHOTS, 'jdvector-electron.png') });
  noErrors(errors);

  // close flow: dirty -> Cancel keeps the window; Save that fails keeps it; Save that works closes it
  await win.evaluate((marker) => {
    window.jdvector.isDirty = () => true;
    window.jdvector.dirtyName = () => 'bracket.jdv';
    window.__saveResult = false;
    window.jdvector.save = async () => {
      await window.jdvectorHost.writeFile({ path: marker, data: 'saved', overwrite: true });
      return window.__saveResult;
    };
  }, path.join(tmp, 'save-marker.txt'));
  await stubMessageBox(app, 2); // Cancel
  await closeWindow(app);
  await sleep(1200);
  let b = await boxes(app);
  check((await windowCount(app)) === 1 && b.length === 1, 'close with unsaved work + Cancel: the window stays');
  check(b[0].title === 'AlmostVector' && b[0].buttons.join('|') === "Save|Don't Save|Cancel" && b[0].message === 'Save changes to bracket.jdv?' && b[0].type === 'warning' && b[0].defaultId === 0 && b[0].cancelId === 2, 'close question: AlmostVector, "Save changes to bracket.jdv?", Save / Don\'t Save / Cancel');
  await stubMessageBox(app, 0); // Save, but the page says it did not save (the user cancelled the file dialog)
  await closeWindow(app);
  await sleep(1500);
  check((await windowCount(app)) === 1 && fs.existsSync(path.join(tmp, 'save-marker.txt')), 'Save that did not save: the window stays, save() was asked');
  fs.rmSync(path.join(tmp, 'save-marker.txt'));
  await win.evaluate(() => { window.__saveResult = true; });
  await closeWindow(app);
  const exitA = await withTimeout(A.exited, 30000, 'the app to quit after Save');
  check(fs.readFileSync(path.join(tmp, 'save-marker.txt'), 'utf8') === 'saved', 'Save that worked: save() ran, then the window closed');
  check(exitA === 0, `the app quit by itself after the window closed (exit ${exitA})`);
  const state = JSON.parse(fs.readFileSync(path.join(userData, 'window-state.json'), 'utf8'));
  check(state.width >= 800 && state.height >= 500, `window-state.json written on close (${state.width}x${state.height})`);

  // ═════════ B: nothing unsaved closes without asking ═════════
  const B = await launchApp([]);
  await stubMessageBox(B.app, 2);
  check((await B.win.evaluate(() => window.__opened.length)) === 0, 'B: no file on the command line, nothing opened');
  await closeWindow(B.app);
  const exitB = await withTimeout(B.exited, 30000, 'the clean window to close');
  check(exitB === 0, `a window with nothing unsaved closes without a question (exit ${exitB})`);

  // ═════════ C: Don't Save closes without saving ═════════
  const C = await launchApp([]);
  await C.win.evaluate((marker) => {
    window.jdvector.isDirty = () => true;
    window.jdvector.save = async () => { await window.jdvectorHost.writeFile({ path: marker, data: 'x', overwrite: true }); return true; };
  }, path.join(tmp, 'never.txt'));
  await stubMessageBox(C.app, 1);
  await closeWindow(C.app);
  const exitC = await withTimeout(C.exited, 30000, "the window to close after Don't Save");
  b = [];
  check(exitC === 0 && !fs.existsSync(path.join(tmp, 'never.txt')), `Don't Save: the window closes and save() is never called (exit ${exitC})`);
  console.log('electron e2e: all checks passed');
} finally {
  clearTimeout(watchdog);
  for (const p of procs) try { p.kill('SIGKILL'); } catch { /* already gone */ }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ }
}
process.exit(0);
