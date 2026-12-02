'use strict';
/**
 * AlmostVector desktop shell (Electron 44, same runtime as JDCAD and JD PDF).
 *   app://jdvector/*   privileged custom protocol serving dist/ (correct MIME types, traversal-safe)
 *   One window, one instance: a second launch ("Open with AlmostVector", double-click) hands its files to the running window.
 *   Settings in %APPDATA%\AlmostVector: prefs.json, recent.json, window-state.json; autosave\<name>.jdv (crash recovery).
 *   Closing with unsaved work asks the page (host:request-dirty-state, host:request-save): Save / Don't Save / Cancel.
 * IPC channels mirror electron/preload.cjs (the page reaches them only through window.jdvectorHost).
 * Test overrides (unpackaged runs only): JDVECTOR_USER_DATA (a throw-away profile), JDVECTOR_DIST_DIR (another dist/).
 * Pure helpers sit at the top and are exported when this file is require()d outside Electron (node:test).
 */
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');

const APP_HOST = 'jdvector';
const APP_PREFIX = `app://${APP_HOST}/`;
const OPEN_EXTENSIONS = new Set(['.jdv', '.svg', '.dxf']); // what the OS may hand us on the command line
const MAX_RECENT = 15;
const MAX_READ_BYTES = 512 * 1024 * 1024;
const MAX_PREFS_BYTES = 1024 * 1024;
const MAX_AUTOSAVE_BYTES = 512 * 1024 * 1024;
const MAX_CLIPBOARD_CHARS = 64 * 1024 * 1024;
const WINDOWS_DEVICE_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i; // reserved on Windows, even with an extension
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8',
  '.jdv': 'application/json; charset=utf-8', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8', // third-party-licenses.txt (Help > About > Open-Source Licenses)
};

// ───────────────────────────── pure helpers ─────────────────────────────

const mimeFor = (f) => MIME[path.extname(f).toLowerCase()] || 'application/octet-stream';

/** app://jdvector/<path> -> a file inside root, or null for foreign / escaping URLs. */
function resolveAppPath(root, requestUrl) {
  let u;
  try { u = new URL(requestUrl); } catch { return null; }
  if (u.protocol !== 'app:' || u.hostname !== APP_HOST) return null;
  let rel;
  try { rel = decodeURIComponent(u.pathname); } catch { return null; }
  if (rel.includes('\0') || rel.includes('\\')) return null;
  if (rel === '' || rel.endsWith('/')) rel += 'index.html';
  const base = path.resolve(root);
  const full = path.resolve(base, '.' + (rel.startsWith('/') ? rel : '/' + rel));
  return full.startsWith(base + path.sep) ? full : null;
}

/** Drawing paths (.jdv, .svg, .dxf, any case) on a command line (skips the exe and flags), resolved against cwd. */
function pickOpenPaths(argv, cwd = process.cwd()) {
  const out = [];
  for (const a of (argv || []).slice(1)) {
    if (typeof a !== 'string' || !a || a.startsWith('-')) continue;
    if (OPEN_EXTENSIONS.has(path.extname(a).toLowerCase())) out.push(path.resolve(cwd, a));
  }
  return out;
}

function autosavePass(raw) {
  let s = String(raw).replace(/[\\/]+/g, ' - ').replace(/[<>:"|?*\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim();
  s = s.replace(/(\.jdv)+$/i, ''); // the store adds .jdv itself
  s = Array.from(s).slice(0, 100).join('').replace(/^[. ]+|[. ]+$/g, '');
  if (WINDOWS_DEVICE_NAME.test(s)) s = `_${s}`;
  return s || 'untitled';
}
/**
 * The file name an autosave is kept under (without .jdv): a safe Windows file name of at most 100 characters. Applying
 * it twice changes nothing, so a name read back from autosave:list finds the same file. src/host.js runs the same
 * rule for the browser fallback (test/electron.test.mjs keeps the two equal).
 */
function safeAutosaveName(name) {
  let s = String(name ?? '');
  for (let i = 0; i < 50; i++) {
    const next = autosavePass(s);
    if (next === s) return s;
    s = next;
  }
  return 'untitled';
}

/** The recent list with `p` moved to the front (same file compared case-insensitively on Windows), 15 at most. */
function addRecentEntry(list, p, now = Date.now(), ignoreCase = process.platform === 'win32') {
  const same = (a) => (ignoreCase ? a.toLowerCase() === p.toLowerCase() : a === p);
  const rest = (Array.isArray(list) ? list : []).filter((e) => e && typeof e.path === 'string' && !same(e.path));
  return [{ path: p, name: path.basename(p), time: now }, ...rest].slice(0, MAX_RECENT);
}

/** string | Uint8Array | ArrayBuffer -> Buffer (a string is written as UTF-8). Anything else is a TypeError. */
function toBuffer(data) {
  if (typeof data === 'string') return Buffer.from(data, 'utf8');
  if (data instanceof Uint8Array) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  throw new TypeError('data must be a string or bytes');
}

/** Dialog filters from the page: [{name, extensions}] cleaned up; All files when none are usable. */
function toFilters(filters) {
  const out = [];
  for (const f of Array.isArray(filters) ? filters : []) {
    if (!f || typeof f.name !== 'string' || !Array.isArray(f.extensions)) continue;
    const extensions = f.extensions.filter((e) => typeof e === 'string').map((e) => e.replace(/^\*?\./, '')).filter((e) => e && !/[\\/:*?"<>|\s]/.test(e.replace(/^\*$/, 'x')));
    if (extensions.length) out.push({ name: f.name.slice(0, 120), extensions });
  }
  return out.length ? out : [{ name: 'All files', extensions: ['*'] }];
}

module.exports = { writeAtomic, resolveAppPath, pickOpenPaths, mimeFor, safeAutosaveName, addRecentEntry, toBuffer, toFilters };
if (!process.versions.electron) return; // required by a Node test: helpers only

// ───────────────────────────── Electron only ─────────────────────────────

const { app, BrowserWindow, ClipboardItem, clipboard, dialog, ipcMain, protocol, session, shell, screen } = require('electron');

const DIST_DIR = path.resolve(process.env.JDVECTOR_DIST_DIR && !app.isPackaged ? process.env.JDVECTOR_DIST_DIR : path.join(__dirname, '..', 'dist'));

if (!app.isPackaged && process.env.JDVECTOR_USER_DATA) app.setPath('userData', path.resolve(process.env.JDVECTOR_USER_DATA));
if (process.platform === 'win32') app.setAppUserModelId('com.jdfab.jdvector');

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
  return;
}

const state = { win: null, ready: false, pendingOpen: pickOpenPaths(process.argv), dirty: false, closing: false, closeApproved: false };
const isAppUrl = (u) => typeof u === 'string' && u.startsWith(APP_PREFIX);
const userFile = (name) => path.join(app.getPath('userData'), name);

function readJson(name, fallback) {
  try {
    const raw = fs.readFileSync(userFile(name), 'utf8');
    return JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  } catch {
    return fallback;
  }
}
function writeJson(name, value) {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  const tmp = userFile(name + '.tmp');
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1));
  fs.renameSync(tmp, userFile(name));
  return value;
}

// ───────────────────────────── window ─────────────────────────────

function initialBounds(saved) {
  const area = screen.getPrimaryDisplay().workArea;
  const def = { width: Math.min(1500, area.width), height: Math.min(950, area.height) };
  if (!saved || !(saved.width > 400 && saved.height > 300)) return def;
  const visible = screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return saved.x < a.x + a.width - 80 && saved.x + saved.width > a.x + 80 && saved.y >= a.y - 20 && saved.y < a.y + a.height - 80;
  });
  return visible ? { x: saved.x, y: saved.y, width: saved.width, height: saved.height } : def;
}

function windowIcon() {
  const ico = path.join(__dirname, '..', 'assets', process.platform === 'win32' ? 'jdvector.ico' : 'jdvector.png');
  return fs.existsSync(ico) ? ico : undefined;
}

let pendingReplies = new Map();
let replySeq = 0;
/** Asks the page something (dirty state, save) and waits for 'host:reply'. */
function askPage(channel, timeoutMs = 600000) {
  const win = state.win;
  if (!win || win.isDestroyed() || !state.ready) return Promise.reject(new Error('page not ready'));
  const id = ++replySeq;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      pendingReplies.delete(id);
      reject(new Error('page did not answer'));
    }, timeoutMs);
    pendingReplies.set(id, { resolve, reject, t });
    win.webContents.send(channel, id);
  });
}
function rejectPending(why) {
  for (const { reject, t } of pendingReplies.values()) {
    clearTimeout(t);
    reject(new Error(why));
  }
  pendingReplies = new Map();
}

/** Close flow: ask the page whether a drawing is unsaved; Save / Don't Save / Cancel. */
async function confirmClose(win) {
  let st;
  try {
    st = await askPage('host:request-dirty-state', 5000);
  } catch {
    st = { dirty: state.dirty, name: '' };
  }
  if (!st.dirty) return true;
  const r = await dialog.showMessageBox(win, {
    type: 'warning', title: 'AlmostVector', buttons: ['Save', "Don't Save", 'Cancel'], defaultId: 0, cancelId: 2, noLink: true,
    message: st.name ? `Save changes to ${st.name}?` : 'Save your changes?',
    detail: "Your changes are lost if you don't save them.",
  });
  if (r.response === 2) return false;
  if (r.response === 1) return true;
  try {
    return (await askPage('host:request-save')) !== false;
  } catch (err) {
    await dialog.showMessageBox(win, { type: 'error', title: 'AlmostVector', message: 'Saving failed', detail: String(err.message || err) });
    return false;
  }
}

function createWindow() {
  const saved = readJson('window-state.json', null);
  const bounds = initialBounds(saved);
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 800,
    minHeight: 500,
    show: false,
    title: 'AlmostVector',
    backgroundColor: '#18202a',
    autoHideMenuBar: true,
    icon: windowIcon(),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  state.win = win;
  state.ready = false;
  state.closeApproved = false;
  win.setMenu(null);
  if (saved?.maximized) win.maximize();
  const showTimer = setTimeout(() => { if (!win.isDestroyed()) win.show(); }, 8000);
  win.once('ready-to-show', () => {
    clearTimeout(showTimer);
    win.show();
  });
  win.on('page-title-updated', (e) => e.preventDefault());
  let saveTimer;
  const saveState = () => {
    if (win.isDestroyed()) return;
    const b = win.getNormalBounds();
    try { writeJson('window-state.json', { x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() }); } catch { /* ignore */ }
  };
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize']) win.on(ev, () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveState, 500); });
  win.on('close', (e) => {
    if (state.closeApproved) {
      clearTimeout(saveTimer);
      saveState();
      return;
    }
    e.preventDefault();
    if (state.closing) return;
    state.closing = true;
    confirmClose(win)
      .then((ok) => {
        if (ok && !win.isDestroyed()) {
          state.closeApproved = true;
          win.close();
        }
      })
      .catch((err) => console.error('close flow failed:', err))
      .finally(() => { state.closing = false; });
  });
  win.on('closed', () => {
    rejectPending('closed');
    state.win = null;
  });
  const wc = win.webContents;
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F12' || ((input.control || input.meta) && input.shift && String(input.key).toLowerCase() === 'i')) {
      event.preventDefault();
      wc.toggleDevTools();
    }
  });
  wc.on('will-navigate', (e, url) => { if (!isAppUrl(url)) e.preventDefault(); });
  wc.on('will-attach-webview', (e) => e.preventDefault());
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  Promise.resolve(wc.setVisualZoomLevelLimits(1, 1)).catch(() => {});
  wc.on('did-navigate', () => {
    state.ready = false;
    rejectPending('navigated');
  });
  wc.on('render-process-gone', async (_e, details) => {
    state.ready = false;
    rejectPending('gone');
    if (details.reason === 'clean-exit' || win.isDestroyed()) return;
    const r = await dialog.showMessageBox(win, { type: 'error', title: 'AlmostVector', buttons: ['Reload', 'Close'], defaultId: 0, cancelId: 1, message: 'The AlmostVector window stopped unexpectedly.', detail: `Reason: ${details.reason}` });
    if (win.isDestroyed()) return;
    if (r.response === 0) wc.reload();
    else {
      state.closeApproved = true;
      win.close();
    }
  });
  win.loadURL(`${APP_PREFIX}index.html`).catch((err) => console.error('loadURL failed:', err.message));
  return win;
}

// ───────────────────────────── IPC ─────────────────────────────

function isTrusted(event) {
  const win = state.win;
  if (!win || win.isDestroyed() || event.sender !== win.webContents) return false;
  return isAppUrl(event.senderFrame ? event.senderFrame.url : event.sender.getURL());
}
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!isTrusted(event)) throw new Error(`${channel}: untrusted sender`);
    return fn(event, ...args);
  });
}

const sameFile = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
const autosaveDir = () => path.join(app.getPath('userData'), 'autosave');
const stripBom = (s) => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s);

/** The folder the last Save As / Open used (the page keeps it in prefs.jdvector.lastDir), else Documents. */
function startFolder(explicit) {
  for (const dir of [explicit, readJson('prefs.json', {})?.jdvector?.lastDir]) {
    if (typeof dir === 'string' && path.isAbsolute(dir) && fs.existsSync(dir)) return dir;
  }
  return app.getPath('documents');
}

async function readDrawingFile(p) {
  if (typeof p !== 'string' || !path.isAbsolute(p)) throw new TypeError('readFile: absolute path required');
  const st = await fsp.stat(p);
  if (!st.isFile()) throw new Error(`${p} is not a file`);
  if (st.size > MAX_READ_BYTES) throw new Error('file is larger than 512 MB');
  return { path: p, name: path.basename(p), bytes: new Uint8Array(await fsp.readFile(p)) };
}

function addRecent(p) {
  return writeJson('recent.json', addRecentEntry(readJson('recent.json', []), p));
}

/** Writes bytes atomically (temp file + rename) so a crash never leaves half a drawing. */
async function writeAtomic(p, data) {
  const tmp = `${p}.jdvector-${process.pid}.tmp`;
  try {
    await fsp.writeFile(tmp, data);
    try {
      await fsp.rename(tmp, p);
    } catch (err) {
      // Windows: the target may be open in another program (rename refused) - fall back to an in-place copy.
      // Any other error says nothing about that, so the target is left untouched and the error goes up.
      if (!err || !['EPERM', 'EACCES', 'EBUSY', 'EXDEV'].includes(err.code)) throw err;
      await fsp.copyFile(tmp, p);
    }
  } finally {
    await fsp.rm(tmp, { force: true }); // after a rename there is nothing to remove
  }
}

// Clipboard: Electron 44's clipboard is the async ClipboardItem one (no writeBuffer / readBuffer any more), so one
// atomic write carries three representations: plain text, the raw image/svg+xml format other programs look for, and a
// private copy of the same SVG that reads back reliably here (reading image/svg+xml gives an empty blob on Linux).
// Only strings from the page ever go into a ClipboardItem, and only under these three fixed types.
const CLIP_SVG_OS = 'electron application/osclipboard;format="image/svg+xml"';
const CLIP_SVG_APP = 'electron application/osclipboard;format="application/x-jdvector-svg"';

function clipboardText(v, what) {
  if (v == null) return '';
  if (typeof v !== 'string') throw new TypeError(`clipboardWrite: ${what} must be a string`);
  if (v.length > MAX_CLIPBOARD_CHARS) throw new RangeError(`clipboardWrite: ${what} is too large`);
  return v;
}

async function readClipboardSvg(item) {
  for (const type of ['image/svg+xml', CLIP_SVG_APP]) {
    if (!item.types.includes(type)) continue;
    try {
      const blob = await item.getType(type);
      if (blob.size > 0 && blob.size <= MAX_CLIPBOARD_CHARS * 4) return stripBom(await blob.text());
    } catch { /* not readable in this form: try the next */ }
  }
  return null;
}

function registerIpc() {
  handle('file:import', async (_e, { filters, multi, defaultPath } = {}) => {
    const r = await dialog.showOpenDialog(state.win, { defaultPath: startFolder(defaultPath), properties: multi ? ['openFile', 'multiSelections'] : ['openFile'], filters: toFilters(filters) });
    if (r.canceled || !r.filePaths.length) return null;
    const files = await Promise.all(r.filePaths.map(readDrawingFile));
    return multi ? files : files[0];
  });
  handle('file:read', (_e, p) => readDrawingFile(p));
  handle('file:export', async (_e, { defaultName, data, filters } = {}) => {
    const buf = toBuffer(data);
    const name = String(defaultName || 'drawing.jdv');
    const defaultPath = path.isAbsolute(name) ? name : path.join(startFolder(), name.replace(/[<>:"/\\|?*\x00-\x1f]+/g, '-'));
    const r = await dialog.showSaveDialog(state.win, { defaultPath, filters: toFilters(filters) });
    if (r.canceled || !r.filePath) return null;
    await writeAtomic(r.filePath, buf);
    return r.filePath;
  });
  handle('file:write', async (_e, { path: p, data, overwrite } = {}) => {
    if (typeof p !== 'string' || !path.isAbsolute(p)) throw new TypeError('writeFile: absolute path required');
    const buf = toBuffer(data);
    if (!overwrite && fs.existsSync(p)) throw new Error(`${path.basename(p)} already exists`);
    await writeAtomic(p, buf);
    return { path: p, size: buf.length };
  });
  handle('prefs:get', () => readJson('prefs.json', {}));
  handle('prefs:set', (_e, obj) => {
    const prefs = obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
    if (JSON.stringify(prefs).length > MAX_PREFS_BYTES) throw new RangeError('prefs too large');
    return writeJson('prefs.json', prefs);
  });
  handle('recent:get', () => readJson('recent.json', []).filter((e) => e && typeof e.path === 'string' && fs.existsSync(e.path)));
  handle('recent:add', (_e, p) => (typeof p === 'string' && path.isAbsolute(p) ? addRecent(p) : readJson('recent.json', [])));
  handle('recent:clear', () => writeJson('recent.json', []));

  // autosave: userData/autosave/<safe name>.jdv (crash recovery)
  handle('autosave:write', async (_e, { name, data } = {}) => {
    if (typeof data !== 'string') throw new TypeError('autosaveWrite: data must be a string');
    if (Buffer.byteLength(data, 'utf8') > MAX_AUTOSAVE_BYTES) throw new RangeError('autosaveWrite: data is too large');
    const safe = safeAutosaveName(name);
    const file = path.join(autosaveDir(), `${safe}.jdv`);
    await fsp.mkdir(autosaveDir(), { recursive: true });
    await writeAtomic(file, Buffer.from(data, 'utf8'));
    const st = await fsp.stat(file);
    return { name: safe, path: file, time: Math.round(st.mtimeMs), size: st.size };
  });
  handle('autosave:list', async () => {
    let names;
    try {
      names = await fsp.readdir(autosaveDir());
    } catch {
      return [];
    }
    const out = [];
    for (const n of names) {
      if (!n.endsWith('.jdv')) continue; // also skips the .tmp file of an interrupted write
      const name = n.slice(0, -'.jdv'.length);
      if (safeAutosaveName(name) !== name) continue; // not a name autosave:read could find again
      const file = path.join(autosaveDir(), n);
      try {
        const st = await fsp.stat(file);
        if (st.isFile()) out.push({ name, path: file, time: Math.round(st.mtimeMs), size: st.size });
      } catch { /* vanished: skip */ }
    }
    return out.sort((a, b) => b.time - a.time);
  });
  handle('autosave:read', async (_e, name) => {
    try {
      return stripBom(await fsp.readFile(path.join(autosaveDir(), `${safeAutosaveName(name)}.jdv`), 'utf8'));
    } catch (err) {
      if (err && ['ENOENT', 'EISDIR', 'ENOTDIR'].includes(err.code)) return null;
      throw err;
    }
  });
  handle('autosave:clear', async (_e, name) => {
    await fsp.rm(path.join(autosaveDir(), `${safeAutosaveName(name)}.jdv`), { force: true });
    return true;
  });

  // clipboard: plain text + (when given) the drawing as SVG
  handle('clipboard:write', async (_e, { text, svg } = {}) => {
    const svgText = clipboardText(svg, 'svg');
    const plain = clipboardText(text, 'text') || svgText; // an svg alone also pastes as text (its source)
    const items = { 'text/plain': plain };
    if (svgText) {
      items[CLIP_SVG_OS] = new Blob([svgText]);
      items[CLIP_SVG_APP] = new Blob([svgText]);
    }
    await clipboard.write([new ClipboardItem(items)]);
    return true;
  });
  handle('clipboard:read', async () => {
    const text = await clipboard.readText();
    let svg = null;
    for (const item of await clipboard.read()) {
      svg = await readClipboardSvg(item);
      if (svg) break;
    }
    return { text, svg };
  });

  handle('app:info', () => ({ version: app.getVersion(), platform: process.platform, electron: process.versions.electron, userData: app.getPath('userData'), isPackaged: app.isPackaged }));
  handle('shell:showItem', (_e, p) => { if (typeof p === 'string' && path.isAbsolute(p)) shell.showItemInFolder(p); });
  handle('win:setTitle', (_e, t) => { if (state.win && !state.win.isDestroyed()) state.win.setTitle(String(t || 'AlmostVector')); });
  handle('win:setDirty', (_e, d) => {
    state.dirty = !!d;
    if (state.win && !state.win.isDestroyed()) state.win.setDocumentEdited(!!d);
  });
  ipcMain.on('renderer:ready', (event) => {
    if (!isTrusted(event)) return;
    state.ready = true;
    const files = state.pendingOpen.splice(0);
    for (const f of files) event.sender.send('open-file', f);
  });
  ipcMain.on('host:reply', (event, { id, value, error } = {}) => {
    if (!isTrusted(event)) return;
    const p = pendingReplies.get(id);
    if (!p) return;
    pendingReplies.delete(id);
    clearTimeout(p.t);
    if (error) p.reject(new Error(error));
    else p.resolve(value);
  });
}

function registerAppProtocol() {
  protocol.handle('app', async (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method Not Allowed', { status: 405 });
    const file = resolveAppPath(DIST_DIR, request.url);
    if (!file) return new Response('Forbidden', { status: 403 });
    let st;
    try { st = await fsp.stat(file); } catch { return new Response('Not Found', { status: 404 }); }
    if (!st.isFile()) return new Response('Not Found', { status: 404 });
    const headers = { 'Content-Type': mimeFor(file), 'Content-Length': String(st.size), 'Cache-Control': 'no-cache' };
    if (request.method === 'HEAD') return new Response(null, { status: 200, headers });
    return new Response(Readable.toWeb(fs.createReadStream(file)), { status: 200, headers });
  });
}

app.on('second-instance', (_e, argv, cwd) => {
  const files = pickOpenPaths(argv, cwd);
  const win = state.win;
  if (!win || win.isDestroyed()) {
    state.pendingOpen.push(...files);
    return;
  }
  if (win.isMinimized()) win.restore();
  win.focus();
  if (state.ready) for (const f of files) win.webContents.send('open-file', f);
  else state.pendingOpen.push(...files);
});

app.whenReady().then(() => {
  const allowed = new Set(['clipboard-sanitized-write', 'clipboard-read', 'fullscreen']);
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, cb, details) => cb(allowed.has(permission) && isAppUrl(details.requestingUrl || wc.getURL())));
  ses.setPermissionCheckHandler((wc, permission, origin) => allowed.has(permission) && isAppUrl(origin));
  registerAppProtocol();
  registerIpc();
  createWindow();
});
app.on('window-all-closed', () => app.quit());
