// A stand-in for the desktop bridge (window.jdvectorHost) for the browser flows: the same methods and result shapes as
// src/host.js documents, with a "disk" kept in localStorage so a reload (or a second page of the same browser context) finds the
// same files, preferences, recent list and autosave copies. A file is text (a .jdv, .svg or .dxf) or, when the page wrote bytes (a PDF,
// a PNG), kept as { b64 } and handed back as bytes. Not a flow itself: it lives in a sub-folder so e2e/run_all.sh does not run it.
//
//   const t = await startEditor({ fakeHost: { files: { 'C:\\Jobs\\bracket.jdv': '...' } } });
//   await t.host.next({ save: ['C:\\Jobs\\new.jdv'] })     // what the next file dialogs answer (a missing answer = Cancel); an open answer may be an array of paths (several files picked)
//   await t.host.files()                                    // { path: text | { b64 } } as the "disk" holds it now
//   await t.host.file(path)                                  // the bytes of one file (a Buffer), text or binary; null when there is none
//   await t.host.clipboard() / .setClipboard({ text, svg })  // what the system clipboard holds / what another program puts there
//   await t.host.log()                                      // every call the page made: [{ call, ... }]
//   await t.host.fail('Disk full')                          // writeFile, and exportFile once its dialog is answered, throw this until fail(null)
//   await t.host.slow(800)                                  // readFile, writeFile and exportFile (after its dialog) take this many ms, until slow(0)
//
// The page can also be asked what the shell would ask it (the close flow): window.__hostCallbacks.requestDirtyState() / .requestSave().

import fs from 'node:fs';

/**
 * The init script: runs in the page before its own scripts. `seed` = { files, recent, prefs } written once per browser context, and
 * the version appInfo reports.
 */
function install(seed) {
  try {
    localStorage.getItem('probe'); // a document without storage (about:blank) gets no bridge
  } catch {
    return;
  }
  const L = 'fakehost.';
  const get = (k, d) => {
    try {
      const raw = localStorage.getItem(L + k);
      return raw == null ? d : JSON.parse(raw);
    } catch {
      return d;
    }
  };
  const put = (k, v) => localStorage.setItem(L + k, JSON.stringify(v));
  if (localStorage.getItem(`${L}seeded`) == null) {
    put('files', seed.files || {});
    put('recent', seed.recent || []);
    put('prefs', seed.prefs || {});
    put('autosave', {});
    localStorage.setItem(`${L}seeded`, '1');
  }
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const abs = (p) => typeof p === 'string' && /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(p);
  const base = (p) => String(p).split(/[\\/]/).pop();
  const toB64 = (u8) => {
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const fromB64 = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  /** What the "disk" keeps: text as text, bytes as { b64 }. */
  const store = (data) => (typeof data === 'string' ? data : { b64: toB64(data instanceof Uint8Array ? data : new Uint8Array(data)) });
  const bytesOf = (body) => (typeof body === 'string' ? enc.encode(body) : fromB64(body.b64));
  const log = [];
  window.__hostLog = log;
  window.__next = { open: [], save: [] };
  window.__failWith = null;
  window.__slow = 0;
  const slowly = () => (window.__slow > 0 ? new Promise((r) => setTimeout(r, window.__slow)) : null);
  window.__hostCallbacks = {};
  window.__clip = { text: '', svg: null };

  const host = {
    async importFile(opts = {}) {
      log.push({ call: 'importFile', filters: opts.filters || null });
      const p = window.__next.open.shift(); // a path, or an array of paths for a dialog where several files are picked (opts.multi)
      if (!p) return null;
      if (Array.isArray(p)) {
        const files = [];
        for (const one of p) files.push(await host.readFile(one));
        return opts.multi ? files : files[0] || null;
      }
      const file = await host.readFile(p);
      return opts.multi ? [file] : file;
    },
    async readFile(p) {
      log.push({ call: 'readFile', path: p });
      await slowly();
      const body = get('files', {})[p];
      if (body == null) throw new Error(`ENOENT: no such file or directory, open '${p}'`);
      return { path: p, name: base(p), bytes: bytesOf(body) };
    },
    async exportFile({ defaultName, data, filters } = {}) {
      log.push({ call: 'exportFile', defaultName, filters: filters || null });
      const p = window.__next.save.shift();
      if (!p) return null; // the user cancelled the dialog: nothing is written, so nothing can fail
      await slowly();
      if (window.__failWith) throw new Error(window.__failWith); // the dialog was answered, the write failed
      const files = get('files', {});
      files[p] = store(data);
      put('files', files);
      window.__lastExport = { path: p, defaultName, bytes: typeof data === 'string' ? enc.encode(data).length : data.length };
      return p;
    },
    async writeFile({ path, data, overwrite } = {}) {
      log.push({ call: 'writeFile', path, overwrite: !!overwrite });
      await slowly();
      if (window.__failWith) throw new Error(window.__failWith);
      if (!abs(path)) throw new TypeError('writeFile: absolute path required');
      const files = get('files', {});
      files[path] = store(data);
      put('files', files);
      return { path, size: bytesOf(files[path]).length };
    },
    async getPrefs() {
      return get('prefs', {});
    },
    async setPrefs(obj) {
      log.push({ call: 'setPrefs' });
      put('prefs', obj && typeof obj === 'object' ? obj : {});
      return get('prefs', {});
    },
    async getRecent() {
      const files = get('files', {});
      return get('recent', []).filter((e) => files[e.path] != null); // like the shell: a file that is gone is left out
    },
    async addRecent(p) {
      log.push({ call: 'addRecent', path: p });
      const list = get('recent', []);
      if (!abs(p)) return list;
      const next = [{ path: p, name: base(p), time: Date.now() }, ...list.filter((e) => e.path !== p)].slice(0, 15);
      put('recent', next);
      return next;
    },
    async clearRecent() {
      log.push({ call: 'clearRecent' });
      put('recent', []);
      return [];
    },
    async autosaveWrite({ name, data } = {}) {
      if (typeof data !== 'string') throw new TypeError('autosaveWrite: data must be a string');
      const safe = String(name || 'untitled').replace(/[\\/:*?"<>|]+/g, ' - ').trim() || 'untitled';
      const all = get('autosave', {});
      all[safe] = { name: safe, time: Date.now(), size: enc.encode(data).length, data };
      put('autosave', all);
      log.push({ call: 'autosaveWrite', name: safe });
      return { name: safe, path: null, time: all[safe].time, size: all[safe].size };
    },
    async autosaveList() {
      return Object.values(get('autosave', {})).map(({ name, time, size }) => ({ name, path: null, time, size })).sort((a, b) => b.time - a.time);
    },
    async autosaveRead(name) {
      return get('autosave', {})[name]?.data ?? null;
    },
    async autosaveClear(name) {
      log.push({ call: 'autosaveClear', name });
      const all = get('autosave', {});
      delete all[name];
      put('autosave', all);
      return true;
    },
    async clipboardWrite({ text: t, svg } = {}) {
      log.push({ call: 'clipboardWrite', chars: String(t ?? svg ?? '').length, svg: !!svg });
      window.__clip = { text: String(t ?? svg ?? ''), svg: svg || null };
      return true;
    },
    async clipboardRead() {
      log.push({ call: 'clipboardRead' });
      return window.__clip;
    },
    /** What the desktop bridge does with a File from a drop on the window: a test marks the File with __path. */
    pathForFile(file) {
      return (file && file.__path) || null;
    },
    async setTitle(t) {
      log.push({ call: 'setTitle', title: t });
      document.title = t;
    },
    async setDirty(d) {
      log.push({ call: 'setDirty', dirty: !!d });
    },
    async showItemInFolder() {},
    async appInfo() {
      return { version: seed.version, electron: null, platform: 'win32' };
    },
    onOpenFile(cb) {
      window.__hostCallbacks.openFile = cb;
      return () => {};
    },
    onRequestDirtyState(cb) {
      window.__hostCallbacks.requestDirtyState = cb;
      return () => {};
    },
    onRequestSave(cb) {
      window.__hostCallbacks.requestSave = cb;
      return () => {};
    },
    rendererReady() {},
  };
  window.jdvectorHost = host;
}

/** What startEditor puts in `initScripts`. */
/** The version the fake host reports (About shows it): this checkout's package.json. */
const VERSION = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;

export const fakeHostScript = (seed = {}) => ({ script: install, arg: { files: seed.files || {}, recent: seed.recent || [], prefs: seed.prefs || {}, version: VERSION } });

/** The test's handle on the fake: what the next dialogs answer, what is on the "disk", what the page called. */
export function hostHandle(page) {
  return {
    /** Queue answers: { open: [path, ...], save: [path, ...] }. A dialog with nothing queued is cancelled. */
    next: (answers) => page.evaluate((a) => {
      window.__next.open.push(...(a.open || []));
      window.__next.save.push(...(a.save || []));
    }, answers),
    files: () => page.evaluate(() => JSON.parse(localStorage.getItem('fakehost.files') || '{}')),
    /** Puts a file on the "disk": text, or bytes (a Buffer / Uint8Array). */
    putFile: (path, body) => page.evaluate(([p, b]) => {
      const f = JSON.parse(localStorage.getItem('fakehost.files') || '{}');
      f[p] = b;
      localStorage.setItem('fakehost.files', JSON.stringify(f));
    }, [path, typeof body === 'string' ? body : { b64: Buffer.from(body).toString('base64') }]),
    /** The bytes of a file on the "disk" (a Buffer), or null. */
    file: async (path) => {
      const body = (await page.evaluate(() => JSON.parse(localStorage.getItem('fakehost.files') || '{}')))[path];
      if (body == null) return null;
      return typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body.b64, 'base64');
    },
    /** The last file the page exported through the Save dialog: { path, defaultName, bytes }. */
    lastExport: () => page.evaluate(() => window.__lastExport || null),
    clipboard: () => page.evaluate(() => ({ ...window.__clip })),
    /** Another program put this on the system clipboard. */
    setClipboard: ({ text, svg } = {}) => page.evaluate(([t, v]) => { window.__clip = { text: String(t ?? v ?? ''), svg: v || null }; }, [text ?? null, svg ?? null]),
    prefs: () => page.evaluate(() => JSON.parse(localStorage.getItem('fakehost.prefs') || '{}')),
    recent: () => page.evaluate(() => JSON.parse(localStorage.getItem('fakehost.recent') || '[]')),
    autosaves: () => page.evaluate(() => JSON.parse(localStorage.getItem('fakehost.autosave') || '{}')),
    log: () => page.evaluate(() => window.__hostLog.slice()),
    clearLog: () => page.evaluate(() => { window.__hostLog.length = 0; }),
    fail: (message) => page.evaluate((m) => { window.__failWith = m; }, message),
    /** Reading and writing take this long (ms); 0 = at once. */
    slow: (ms) => page.evaluate((m) => { window.__slow = m; }, ms),
    /** What the shell asks before it closes the window. */
    dirtyState: () => page.evaluate(() => window.__hostCallbacks.requestDirtyState()),
    requestSave: () => page.evaluate(() => window.__hostCallbacks.requestSave()),
  };
}
