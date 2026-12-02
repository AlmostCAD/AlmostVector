'use strict';
/**
 * AlmostVector preload: exposes `window.jdvectorHost` (see src/host.js for the API). contextIsolation + sandbox are on, so
 * this file may only require('electron'). Same method names as JD PDF's window.jdpdfHost where they overlap; the
 * autosave and clipboard methods are AlmostVector's own.
 */
const { contextBridge, ipcRenderer, webUtils } = require('electron');

function cleanError(err) {
  const raw = String((err && err.message) || err);
  const m = /^Error invoking remote method '[^']*': (?:\w*Error: )?([\s\S]*)$/.exec(raw);
  return new Error(m ? m[1] : raw);
}
async function invoke(channel, ...args) {
  try {
    return await ipcRenderer.invoke(channel, ...args);
  } catch (err) {
    throw cleanError(err);
  }
}
function safely(fn, ...args) {
  try {
    const r = fn(...args);
    if (r && typeof r.catch === 'function') r.catch(() => {});
  } catch {
    /* ignore */
  }
}

/** The path on disk of a File from a drop on the window (Electron removed File.path); null when the File is not backed by a file on disk. */
function pathForFile(file) {
  try {
    const p = webUtils && typeof webUtils.getPathForFile === 'function' ? webUtils.getPathForFile(file) : '';
    return typeof p === 'string' && p ? p : null;
  } catch {
    return null;
  }
}

const openListeners = new Set();
const openQueue = [];
let dirtyHandler = null;
let saveHandler = null;

ipcRenderer.on('open-file', (_e, p) => {
  if (openListeners.size === 0) openQueue.push(p);
  else for (const cb of openListeners) safely(cb, p);
});
function answer(id, handler, shape) {
  if (typeof handler !== 'function') {
    ipcRenderer.send('host:reply', { id, error: 'no handler registered' });
    return;
  }
  Promise.resolve()
    .then(() => handler())
    .then((v) => ipcRenderer.send('host:reply', { id, value: shape(v) }))
    .catch((err) => ipcRenderer.send('host:reply', { id, error: String((err && err.message) || err) }));
}
ipcRenderer.on('host:request-dirty-state', (_e, id) => answer(id, dirtyHandler, (v) => ({ dirty: !!(v && v.dirty), name: v && typeof v.name === 'string' ? v.name : '' })));
ipcRenderer.on('host:request-save', (_e, id) => answer(id, saveHandler, (v) => v !== false));

contextBridge.exposeInMainWorld('jdvectorHost', {
  importFile: (args) => invoke('file:import', args),
  readFile: (p) => invoke('file:read', p),
  exportFile: (args) => invoke('file:export', args),
  writeFile: (args) => invoke('file:write', args),
  getPrefs: () => invoke('prefs:get'),
  setPrefs: (obj) => invoke('prefs:set', obj),
  getRecent: () => invoke('recent:get'),
  addRecent: (p) => invoke('recent:add', p),
  clearRecent: () => invoke('recent:clear'),
  autosaveWrite: (args) => invoke('autosave:write', args),
  autosaveList: () => invoke('autosave:list'),
  autosaveRead: (name) => invoke('autosave:read', name),
  autosaveClear: (name) => invoke('autosave:clear', name),
  clipboardWrite: (args) => invoke('clipboard:write', args),
  clipboardRead: () => invoke('clipboard:read'),
  appInfo: () => invoke('app:info'),
  showItemInFolder: (p) => invoke('shell:showItem', p),
  setTitle: (t) => invoke('win:setTitle', t),
  setDirty: (d) => invoke('win:setDirty', d),
  pathForFile,
  onOpenFile(cb) {
    if (typeof cb !== 'function') throw new TypeError('onOpenFile: callback required');
    openListeners.add(cb);
    while (openQueue.length) safely(cb, openQueue.shift());
    return () => openListeners.delete(cb);
  },
  onRequestDirtyState(cb) {
    dirtyHandler = typeof cb === 'function' ? cb : null;
    return () => { if (dirtyHandler === cb) dirtyHandler = null; };
  },
  onRequestSave(cb) {
    saveHandler = typeof cb === 'function' ? cb : null;
    return () => { if (saveHandler === cb) saveHandler = null; };
  },
  // the AlmostCAD hub's questions (its own preload sends them); this standalone window never does, but the host has the same methods
  onRecoveryRequest: () => () => {},
  onPaletteRequest: () => () => {},
  rendererReady: () => ipcRenderer.send('renderer:ready'),
});
