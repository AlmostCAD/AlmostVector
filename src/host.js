/**
 * AlmostVector host: what the workspace needs from the program around it. Method names and result shapes match JD PDF's
 * src/host.js (and JDcad's src/io/host.js where they overlap), so inside the JDcad hub the workspace is simply given the
 * hub's host.
 *
 *   importFile({filters, binary: true, multi}) -> {path, name, bytes} | [{...}] (multi) | null (cancelled)
 *                                                  bytes is always a Uint8Array (a .jdv / .svg / .dxf is decoded by the caller)
 *   readFile(absPath)                          -> {path, name, bytes}      (desktop: recent files, drag-drop, "open with")
 *   exportFile({defaultName, data, filters})   -> path | null              (Save As dialog + write; data: string | Uint8Array)
 *   writeFile({path, data, overwrite: true})   -> {path, size}             (Save to the same file)
 *   getPrefs() -> object   setPrefs(object)    (the WHOLE object is replaced: read, change your key, write back)
 *   getRecent() -> [{path, name, time}] (15 at most, newest first)   addRecent(path)   clearRecent()
 *   autosaveWrite({name, data}) -> {name, path, time, size}     data: the .jdv text; name is made a safe file name
 *   autosaveList() -> [{name, path, time, size}] newest first   autosaveRead(name) -> string | null   autosaveClear(name)
 *   clipboardWrite({text, svg?}) -> true       clipboardRead() -> {text, svg}   (svg: string | null)
 *   pathForFile(file) -> string | null          the path on disk of a File the page was handed (a drop on the window); null when it has none
 *                                                (a browser never has one; on the desktop a File made in the page, or from a web address, has none either)
 *   setTitle(text)   setDirty(bool)   showItemInFolder(path)   appInfo() -> {version, electron, platform, ...}
 *   onOpenFile(cb)  onRequestDirtyState(cb)  onRequestSave(cb)  rendererReady()   (standalone window only)
 *   onPaletteRequest(cb(req))   the hub's Ctrl+K / F1 / Show me questions (src/app/helpshow.js)
 *   onRecoveryRequest(cb('now' | 'discard'))   the AlmostCAD hub asks for a recovery copy now, or for none (closed with Don't Save)
 *
 * Desktop: window.jdvectorHost (electron/preload.cjs). Browser fallback (tests, a plain browser tab): a hidden
 * <input type=file>, a download for saves and exports, localStorage for prefs / recent / autosave, navigator.clipboard
 * text for the clipboard. In a browser the clipboard holds ONE text, so clipboardWrite puts the svg there when it is
 * given and clipboardRead gives that text back as `svg` when it starts with "<svg" or "<?xml" (see looksLikeSvg). On the
 * desktop `svg` is only set when the clipboard really carries image/svg+xml, so callers that also want SVG source
 * pasted as plain text use looksLikeSvg(text) themselves.
 * Nothing here touches window / document / localStorage until a method is called, so this module imports cleanly in Node.
 */

export const JDV_FILTER = { name: 'AlmostVector drawing (*.jdv)', extensions: ['jdv'] };
export const SVG_FILTER = { name: 'SVG drawing (*.svg)', extensions: ['svg'] };
export const DXF_FILTER = { name: 'DXF drawing (*.dxf)', extensions: ['dxf'] };
export const PDF_FILTER = { name: 'PDF files (*.pdf)', extensions: ['pdf'] };
export const PNG_FILTER = { name: 'PNG image (*.png)', extensions: ['png'] };
/** File > Open: every kind of drawing first, then each kind on its own. */
export const OPEN_FILTERS = [{ name: 'All drawings (*.jdv, *.svg, *.dxf)', extensions: ['jdv', 'svg', 'dxf'] }, JDV_FILTER, SVG_FILTER, DXF_FILTER];

const MAX_RECENT = 15;
const KEY_PREFS = 'jdvector.prefs';
const KEY_RECENT = 'jdvector.recent';
const KEY_AUTOSAVE = 'jdvector.autosave.';
const WINDOWS_DEVICE_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i; // reserved on Windows, even with an extension
const MIME_BY_EXT = { jdv: 'application/json', svg: 'image/svg+xml', dxf: 'application/dxf', pdf: 'application/pdf', png: 'image/png' };

export const basename = (p) => String(p ?? '').split(/[\\/]/).pop();
/** Folder of a path ('' when it has none). */
export const dirname = (p) => (/[\\/]/.test(String(p ?? '')) ? String(p).replace(/[\\/][^\\/]*$/, '') : '');
/** folder + name with the folder's own separator. */
export const joinPath = (dir, name) => (dir ? `${dir}${dir.includes('\\') || !dir.includes('/') ? '\\' : '/'}${name}` : name);
/** A name that is safe as a Windows file name ("M-101 / Level 1" -> "M-101 - Level 1"). */
export const safeFileName = (s) => String(s ?? '').replace(/[\\/]+/g, ' - ').replace(/[<>:"|?*\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 150) || 'file';

/** True for text that is SVG source: it starts (after blanks) with "<svg" or "<?xml". */
export const looksLikeSvg = (text) => typeof text === 'string' && /^\uFEFF?\s*(?:<svg[\s>]|<\?xml)/i.test(text);

function autosavePass(raw) {
  let s = String(raw).replace(/[\\/]+/g, ' - ').replace(/[<>:"|?*\x00-\x1f]/g, '').replace(/\s+/g, ' ').trim();
  s = s.replace(/(\.jdv)+$/i, ''); // the store adds .jdv itself
  s = Array.from(s).slice(0, 100).join('').replace(/^[. ]+|[. ]+$/g, '');
  if (WINDOWS_DEVICE_NAME.test(s)) s = `_${s}`;
  return s || 'untitled';
}
/**
 * The file name an autosave is kept under (without .jdv): a safe Windows file name of at most 100 characters.
 * Applying it twice changes nothing, so a name read back from autosaveList() finds the same file. The same rule runs in
 * electron/main.cjs (test/electron.test.mjs keeps the two equal).
 */
export function safeAutosaveName(name) {
  let s = String(name ?? '');
  for (let i = 0; i < 50; i++) {
    const next = autosavePass(s);
    if (next === s) return s;
    s = next;
  }
  return 'untitled';
}

/** Adds the first filter's extension when `name` has none ('part' -> 'part.jdv'); keeps the name as it is otherwise. */
export function ensureExtension(name, filters) {
  const n = String(name ?? '') || 'drawing';
  if (/\.[^./\\]+$/.test(n)) return n;
  const ext = (Array.isArray(filters) ? filters : []).flatMap((f) => f?.extensions || []).find((e) => e && e !== '*');
  return ext ? `${n}.${ext}` : n;
}

const isAbsolutePath = (p) => typeof p === 'string' && /^(?:[A-Za-z]:[\\/]|\\\\|\/)/.test(p);
const utf8Length = (s) => new TextEncoder().encode(s).length;

/** localStorage with JSON values; an in-memory map takes over for what storage refuses (blocked, private mode, quota). */
const mem = new Map();
const kv = {
  get(key) {
    if (mem.has(key)) return mem.get(key);
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? undefined : JSON.parse(raw);
    } catch {
      return undefined;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      mem.delete(key);
    } catch {
      mem.set(key, value);
    }
    return value;
  },
  del(key) {
    mem.delete(key);
    try { localStorage.removeItem(key); } catch { /* storage blocked: nothing to remove */ }
  },
  keys(prefix) {
    const out = new Set([...mem.keys()].filter((k) => k.startsWith(prefix)));
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(prefix)) out.add(k);
      }
    } catch { /* storage blocked */ }
    return [...out];
  },
};

function pickFiles({ filters, multi }) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = !!multi;
    const exts = (filters || []).flatMap((f) => f.extensions || []).filter((e) => e !== '*');
    if (exts.length) input.accept = exts.map((e) => '.' + e).join(',');
    input.style.display = 'none';
    let done = false;
    input.addEventListener('change', async () => {
      done = true;
      const files = await Promise.all([...input.files].map(async (f) => ({ path: null, name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })));
      input.remove();
      resolve(files.length ? (multi ? files : files[0]) : null);
    });
    input.addEventListener('cancel', () => {
      if (!done) resolve(null);
      input.remove();
    });
    document.body.appendChild(input);
    input.click();
  });
}

function download(name, data) {
  const ext = String(name).split('.').pop().toLowerCase();
  const blob = new Blob([data], { type: MIME_BY_EXT[ext] || 'application/octet-stream' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 1000);
}

let lastCopy = null; // what this page last copied: used when the system clipboard cannot be read (permission, headless)

/** Browser fallback with the same API as the desktop bridge. */
export const browserHost = {
  isDesktop: false,
  importFile: (opts = {}) => pickFiles(opts),
  async readFile(p) {
    throw new Error(`cannot open ${p} in a browser`);
  },
  async exportFile({ defaultName, data, filters } = {}) {
    const name = ensureExtension(defaultName, filters);
    download(name, data);
    return name;
  },
  async writeFile({ path, data } = {}) {
    download(basename(path) || 'drawing.jdv', data);
    return { path, size: typeof data === 'string' ? utf8Length(data) : data.length };
  },
  async getPrefs() {
    return kv.get(KEY_PREFS) || {};
  },
  async setPrefs(obj) {
    return kv.set(KEY_PREFS, obj && typeof obj === 'object' ? obj : {});
  },
  async getRecent() {
    const list = kv.get(KEY_RECENT);
    return Array.isArray(list) ? list.filter((e) => e && typeof e.path === 'string') : [];
  },
  async addRecent(p) {
    const list = await browserHost.getRecent();
    if (!isAbsolutePath(p)) return list; // a browser has no paths: nothing to reopen later
    return kv.set(KEY_RECENT, [{ path: p, name: basename(p), time: Date.now() }, ...list.filter((e) => e.path !== p)].slice(0, MAX_RECENT));
  },
  async clearRecent() {
    return kv.set(KEY_RECENT, []);
  },
  async autosaveWrite({ name, data } = {}) {
    if (typeof data !== 'string') throw new TypeError('autosaveWrite: data must be a string');
    const safe = safeAutosaveName(name);
    const rec = { name: safe, time: Date.now(), size: utf8Length(data), data };
    kv.set(KEY_AUTOSAVE + safe, rec);
    return { name: safe, path: null, time: rec.time, size: rec.size };
  },
  async autosaveList() {
    const out = [];
    for (const key of kv.keys(KEY_AUTOSAVE)) {
      const rec = kv.get(key);
      if (rec && typeof rec.data === 'string') out.push({ name: key.slice(KEY_AUTOSAVE.length), path: null, time: Number(rec.time) || 0, size: Number(rec.size) || 0 });
    }
    return out.sort((a, b) => b.time - a.time);
  },
  async autosaveRead(name) {
    const rec = kv.get(KEY_AUTOSAVE + safeAutosaveName(name));
    return rec && typeof rec.data === 'string' ? rec.data : null;
  },
  async autosaveClear(name) {
    kv.del(KEY_AUTOSAVE + safeAutosaveName(name));
    return true;
  },
  async clipboardWrite({ text, svg } = {}) {
    const hasSvg = typeof svg === 'string' && svg !== '';
    const payload = hasSvg ? svg : String(text ?? '');
    lastCopy = payload;
    try {
      await navigator.clipboard.writeText(payload);
    } catch { /* blocked (permission, insecure page): the copy stays inside this page */ }
    return true;
  },
  async clipboardRead() {
    let text = null;
    try {
      text = await navigator.clipboard.readText();
    } catch { /* blocked: fall back to this page's own last copy */ }
    if (text == null) text = lastCopy ?? '';
    return { text, svg: looksLikeSvg(text) ? text : null };
  },
  async setTitle(t) {
    document.title = t;
  },
  async setDirty() {},
  async showItemInFolder() {},
  pathForFile: () => null,
  async appInfo() {
    return { version: 'browser', platform: 'browser', electron: null };
  },
  onOpenFile: () => () => {},
  onRequestDirtyState: () => () => {},
  onRequestSave: () => () => {},
  onRecoveryRequest: () => () => {},
  onPaletteRequest: () => () => {},
  rendererReady() {},
};

/** The Electron bridge when present (window.jdvectorHost), else the browser fallback. */
export function defaultHost() {
  const bridge = typeof window !== 'undefined' ? window.jdvectorHost : null;
  return bridge ? { isDesktop: true, ...bridge } : browserHost;
}
