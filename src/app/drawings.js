/**
 * The open drawings: one tab each. Every drawing keeps its own session (document, undo history, selection), file name and path, unsaved
 * mark, view (zoom and position), isolation, Layers panel folding, Transform Again step and autosave copy. The app object shows one of
 * them at a time: `app.session`, `app.file` and `app.extraDirty` are the active drawing's, and switching swaps them (app.setSession).
 *
 *   drawings.rows()                 [{ id, name, path, dirty, fresh, active }] in tab order (pure rows: drawinglist.js)
 *   drawings.add(session, { name, path, imported })   a new tab, brought up; a lone untouched Untitled is replaced instead
 *   drawings.activate(id)           brings a tab up                                      -> true / false
 *   drawings.findByPath(path)       the id of the open drawing that is this file, or null
 *   drawings.close(id)              asks Save / Don't Save / Cancel when it has changes  -> true when it is closed
 *   drawings.closeAll()             closes them one by one; one Cancel stops              -> true when all are closed
 *   drawings.next() / .prev()       the neighbour tab, wrapping round
 *   drawings.saveAll()              saves every unsaved drawing (Save As for an untitled one); one Cancel stops -> true / false
 *   drawings.isDirty() / .dirtyNames() / .dirtyLabel()
 * Closing the last drawing leaves one fresh Untitled. Events: app.emit('drawings') whenever the list or a tab's name or mark changes.
 */
import { createDoc } from '../core/doc/model.js';
import { createSession } from '../core/engine.js';
import { findByPath, loneFresh, indexAfterClose, cycleIndex, dirtyNames, dirtyLabel } from './drawinglist.js';
import { isolationStack, setIsolationStack } from './isolation.js';
import { askUnsavedChanges } from './dialogs/questions.js';

export function createDrawings(app) {
  let seq = 0;
  const list = []; // entries: { id, session, file, extraDirty, source, snap, autoDoc, autoName }
  let active = null;

  const make = (session, file, extraDirty, source = null) => ({
    id: `d${++seq}`, session, file, extraDirty: !!extraDirty, source, snap: null, autoDoc: null, autoName: null,
  });

  /** The live values of the active drawing are on the app: copy them into its entry. */
  function sync() {
    if (!active) return;
    active.session = app.session;
    active.file = app.file;
    active.extraDirty = app.extraDirty;
  }

  const dirtyOf = (e) => !!(e.session.dirty || e.extraDirty);
  const pathOf = (e) => e.file.path || e.source || null;

  function rows() {
    sync();
    return list.map((e) => ({
      id: e.id, name: e.file.name, path: e.file.path, dirty: dirtyOf(e), active: e === active,
      fresh: !e.file.path && !e.source && !dirtyOf(e) && !e.session.canUndo() && !e.session.canRedo(),
    }));
  }

  function snapshot(e) {
    const v = app.view;
    e.snap = { zoom: v.zoom, ox: v.ox, oy: v.oy, iso: isolationStack(app), fold: app.layersFold?.get() || null, alignKey: app.alignKey, lastTransform: app.lastTransform };
  }

  /** Makes `e` the drawing the app shows. `leaving` (the drawing that was shown) is remembered unless it is gone. */
  function show(e, leaving) {
    if (leaving) snapshot(leaving);
    active = e;
    app.file = e.file;
    app.extraDirty = e.extraDirty;
    app.setSession(e.session);
    const s = e.snap;
    if (s) {
      const v = app.view;
      v.zoom = s.zoom;
      v.ox = s.ox;
      v.oy = s.oy;
      v.changed();
      setIsolationStack(app, s.iso);
      app.layersFold?.set(s.fold);
      app.alignKey = s.alignKey;
      app.lastTransform = s.lastTransform;
    } else app.layersFold?.set(null); // a drawing brought up for the first time starts with every layer open
    app.emit('drawings');
    app.emit('title');
  }

  function init() {
    active = make(app.session, app.file, app.extraDirty);
    list.push(active);
  }

  function add(session, { name = 'Untitled', path = null, imported = false, source = null } = {}) {
    sync();
    const file = { name, path };
    const entry = make(session, file, imported, source);
    const lone = loneFresh(rows());
    const old = active;
    if (lone) {
      const i = list.findIndex((e) => e.id === lone.id);
      app.autosave?.forget(list[i]);
      list.splice(i, 1, entry);
      show(entry, null);
    } else {
      list.push(entry);
      show(entry, old);
    }
    return entry.id;
  }

  const byId = (id) => list.find((e) => e.id === id) || null;

  function activate(id) {
    const e = byId(id);
    if (!e) return false;
    if (e === active) return true;
    sync();
    show(e, active);
    return true;
  }

  function findPath(path) {
    sync();
    const r = findByPath(list.map((e) => ({ id: e.id, path: pathOf(e) })), path);
    return r ? r.id : null;
  }

  /** Removes an entry that is done with (saved or given up), and brings up its neighbour; a fresh Untitled when it was the last. */
  function remove(e) {
    const i = list.indexOf(e);
    if (i < 0) return;
    app.autosave?.forget(e);
    const wasActive = e === active;
    const nextIdx = indexAfterClose(list.length, i);
    list.splice(i, 1);
    if (!wasActive) {
      app.emit('drawings');
      app.emit('title');
      return;
    }
    let next;
    if (nextIdx < 0) {
      const doc = createDoc({ w: 11, h: 8.5 });
      next = make(createSession({ doc, prefs: app.prefs }), { name: 'Untitled', path: null }, false);
      list.push(next);
    } else next = list[nextIdx];
    show(next, null);
  }

  async function close(id) {
    const e = byId(id);
    if (!e) return true;
    sync();
    if (dirtyOf(e)) {
      const before = active;
      if (e !== active) activate(e.id);
      const answer = await askUnsavedChanges(app.file.name);
      let ok = false;
      if (answer === 'save') ok = await app.files.save();
      else if (answer === 'discard') ok = true;
      if (!ok) {
        if (before && before !== e && byId(before.id)) activate(before.id);
        return false;
      }
    }
    remove(e);
    return true;
  }

  async function closeAll() {
    for (const id of list.map((e) => e.id)) {
      if (!(await close(id))) return false;
    }
    return true;
  }

  function step(n) {
    sync();
    if (list.length < 2) return false;
    const i = cycleIndex(list.length, list.indexOf(active), n);
    return activate(list[i].id);
  }

  async function saveAll() {
    sync();
    const back = active;
    for (const e of [...list]) {
      if (!byId(e.id)) continue;
      sync();
      if (!dirtyOf(e)) continue;
      activate(e.id);
      if (!(await app.files.save())) return false;
    }
    if (back && byId(back.id)) activate(back.id);
    return true;
  }

  init();
  return {
    rows, add, activate, findByPath: findPath, close, closeAll, saveAll,
    next: () => step(1),
    prev: () => step(-1),
    entries: () => { sync(); return list; },
    current: () => { sync(); return active; },
    isDirty: () => rows().some((r) => r.dirty),
    dirtyNames: () => dirtyNames(rows()),
    dirtyLabel: () => dirtyLabel(rows()),
    count: () => list.length,
    /** A file was saved under a path: it is no longer "the file it was imported from". */
    savedAs: () => { if (active) active.source = null; },
  };
}
