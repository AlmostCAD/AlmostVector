// L2 · The session: the document plus its undo history, the selection and the active layer, and the one door to change
// anything: execute(id, params). Commands are in ./commands/*.js; the bookkeeping of steps is ./history.js.
//
//   const s = createSession({ doc, prefs });
//   s.execute('object.move', { ids: ['p3'], dx: 1, dy: 0 })   -> { ok: true, selection, changed } | { ok: false, error }
//   s.undo() / s.redo() -> true when a step was undone / redone
//   const m = s.historyMark(); ...commands...; s.rollbackTo(m)   goes back to the mark as if nothing had been done since (a Pen path
//   that ends with one point): no step to undo or redo is left, and the drawing is "saved" again if it was at the mark.
//
// Everything the session hands out (document, selection, journal) is immutable: change it only through commands.
// This file also holds the preferences (DEFAULT_PREFS, normalizePrefs, mergePrefs): session-wide settings the commands read.

import { produce, freeze } from 'immer';
import { createHistory } from './history.js';
import { getCommand, CommandError } from './commands/registry.js';
import './commands/index.js'; // defines every command
import { createDoc, cloneJson, jsonEqual, validateDoc, itemLookup, shareIndex } from './doc/model.js';
import { anchorCount } from './geom/path.js';

// ---------------------------------------------------------------------------------------------------------------
// preferences

/** Defaults. units: 'frac' | 'dec' | 'mm' | 'pt'; coords: 'cad' | 'down'; wheel: 'zoom' | 'scroll'; theme: 'system' | 'light' | 'dark'. */
export const DEFAULT_PREFS = Object.freeze({
  units: 'frac', // how lengths are shown: inches as fractions, inches as decimals, millimetres, points
  coords: 'cad', // 'cad' = origin bottom-left, Y up; 'down' = origin top-left, Y down
  nudge: 1 / 16, // arrow-key step, inches
  bigNudge: 10, // Shift + arrow = this many nudges
  scaleStrokes: false, // scaling an object scales its stroke width (off by default: a 1/16" part keeps its line weight; D154)
  scaleCorners: false, // resizing a rounded rectangle scales its corner radius (off by default: the corners keep their size)
  wheel: 'zoom', // the mouse wheel: 'zoom' (at the pointer) | 'scroll' (a touchpad swipe always scrolls, a pinch always zooms)
  snapping: true, // the master switch of all snapping (F3, View > Snapping); the three switches below keep their own state
  snapGrid: false, // snap to the grid
  gridSize: 1, // major grid spacing, inches
  gridDivisions: 8, // subdivisions between major lines
  showGrid: false,
  smartGuides: true,
  snapPoints: true, // snap to anchors, centres and alignment
  snapTolPx: 6, // snap distance, screen pixels
  pencilTol: 2, // Pencil fit tolerance, screen pixels at the zoom it was drawn
  autosaveMinutes: 5, // 0 = off
  theme: 'system',
});

const oneOf = (...values) => (v) => values.includes(v);
const positive = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
const bool = (v) => typeof v === 'boolean';

/** One validator per key: true when the value is acceptable. */
const VALID_PREF = {
  units: oneOf('frac', 'dec', 'mm', 'pt'),
  coords: oneOf('cad', 'down'),
  nudge: positive,
  bigNudge: positive,
  scaleStrokes: bool,
  scaleCorners: bool,
  wheel: oneOf('zoom', 'scroll'),
  snapping: bool,
  snapGrid: bool,
  gridSize: positive,
  gridDivisions: (v) => Number.isInteger(v) && v >= 1 && v <= 100,
  showGrid: bool,
  smartGuides: bool,
  snapPoints: bool,
  snapTolPx: positive,
  pencilTol: positive,
  autosaveMinutes: (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0,
  theme: oneOf('system', 'light', 'dark'),
};

/**
 * A complete, valid preferences object from anything: unknown keys are dropped, missing or bad values (wrong type, out of
 * range, unknown choice) take the default. Always returns a new plain object with exactly the keys of DEFAULT_PREFS.
 */
export function normalizePrefs(obj) {
  const src = obj !== null && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
  const out = {};
  for (const key of Object.keys(DEFAULT_PREFS)) {
    out[key] = Object.prototype.hasOwnProperty.call(src, key) && VALID_PREF[key](src[key]) ? src[key] : DEFAULT_PREFS[key];
  }
  return out;
}

/** normalizePrefs({ ...prefs, ...patch }): change some preferences, keeping the rest (bad patch values are ignored). */
export function mergePrefs(prefs, patch) {
  const base = normalizePrefs(prefs);
  const p = patch !== null && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
  const out = { ...base };
  for (const key of Object.keys(DEFAULT_PREFS)) {
    if (Object.prototype.hasOwnProperty.call(p, key) && VALID_PREF[key](p[key])) out[key] = p[key];
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// selection

const deepFreeze = (o) => {
  for (const v of Object.values(o)) if (v && typeof v === 'object' && !Object.isFrozen(v)) deepFreeze(v);
  return Object.freeze(o);
};

/** The empty selection (frozen). */
export const EMPTY_SELECTION = deepFreeze({ items: [], anchors: {} });

/**
 * A frozen selection that is valid for `doc`, from anything shaped like one: ids that are not in the document go,
 * repeats go, anchors whose path or [subpath, anchor] place does not exist go. `{ items, anchors }` always has both keys.
 */
export function cleanSelection(doc, sel) {
  const items = [];
  const anchors = {};
  if (!sel || typeof sel !== 'object') return EMPTY_SELECTION;
  const lookup = itemLookup(doc); // the document's own index when it has one: a few ids cost a few lookups, not a walk of everything
  if (Array.isArray(sel.items) && sel.items.length) {
    const seen = new Set();
    for (const id of sel.items) {
      if (typeof id !== 'string' || seen.has(id) || !lookup(id)) continue;
      seen.add(id);
      items.push(id);
    }
  }
  if (sel.anchors && typeof sel.anchors === 'object') {
    const ids = Object.keys(sel.anchors);
    for (const id of ids) {
      const item = lookup(id);
      const list = sel.anchors[id];
      if (!item || item.type !== 'path' || !Array.isArray(list)) continue;
      const kept = [];
      const dup = new Set();
      for (const pair of list) {
        if (!Array.isArray(pair) || pair.length !== 2) continue;
        const [s, a] = pair;
        const sp = Number.isInteger(s) ? item.subpaths[s] : undefined;
        if (!sp || !Number.isInteger(a) || a < 0 || a >= anchorCount(sp) || dup.has(`${s}:${a}`)) continue;
        dup.add(`${s}:${a}`);
        kept.push([s, a]);
      }
      if (kept.length) anchors[id] = kept;
    }
  }
  if (!items.length && !Object.keys(anchors).length) return EMPTY_SELECTION;
  return deepFreeze({ items, anchors });
}

// ---------------------------------------------------------------------------------------------------------------
// the session

const hasLayer = (doc, id) => typeof id === 'string' && doc.layers.some((l) => l.id === id);
const topLayerId = (doc) => doc.layers[doc.layers.length - 1].id;

/**
 * A new editing session.
 *   doc            the starting document (copied; the session never changes the object you pass)
 *   prefs          preferences (normalizePrefs is applied; the commands read scaleStrokes)
 *   historyLimit   most undo steps kept (default 500)
 * Throws RangeError when the document is not valid (the message says what is wrong).
 */
export function createSession({ doc, prefs, historyLimit } = {}) {
  const start = doc === undefined ? createDoc() : doc;
  const problems = validateDoc(start);
  if (problems.length) throw new RangeError(`This is not a valid AlmostVector document: ${problems[0]}${problems.length > 1 ? ` (and ${problems.length - 1} more)` : ''}`);

  let current = freeze(cloneJson(start), true);
  let selection = EMPTY_SELECTION;
  let activeLayer = topLayerId(current);
  let currentPrefs = deepFreeze(normalizePrefs(prefs));
  const history = createHistory(historyLimit === undefined ? {} : { limit: historyLimit });
  const listeners = { change: new Set(), selection: new Set() };

  const emit = (type, payload) => {
    for (const cb of [...listeners[type]]) {
      try {
        cb(payload);
      } catch {
        // a listener that throws must not break the session or the listeners after it
      }
    }
  };

  /** The active layer to use after the document became `d`: `wanted` if it exists, else the one we had, else the top one. */
  const settleActive = (d, wanted) => (hasLayer(d, wanted) ? wanted : hasLayer(d, activeLayer) ? activeLayer : topLayerId(d));

  const fail = (error, internal) => (internal ? { ok: false, error, internal: true } : { ok: false, error });

  const session = {
    /** The document (immutable). */
    get doc() {
      return current;
    },
    /** The selection { items, anchors } (immutable; a new object whenever it changes). */
    get selection() {
      return selection;
    },
    /** The layer id new drawing goes on. */
    get activeLayer() {
      return activeLayer;
    },
    /** The preferences in force (immutable). */
    get prefs() {
      return currentPrefs;
    },
    /** True when the document differs from the last markSaved() (follows undo and redo). */
    get dirty() {
      return history.dirty;
    },
    /** Every command executed and still in effect, oldest first: [{ id, params, ctx: { selection, activeLayer, prefs } }]. */
    get journal() {
      return Object.freeze(history.applied().map((step) => step.entry));
    },

    /**
     * Runs a command: { ok: true, selection, changed } (changed = a history step was made) or { ok: false, error } with the
     * reason in plain words. A failed command changes nothing at all. A command that leaves the document as it was makes
     * no history step.
     */
    execute(id, params) {
      const cmd = getCommand(id);
      if (!cmd) return fail(`There is no command "${String(id)}"`);
      if (params !== undefined && params !== null && (typeof params !== 'object' || Array.isArray(params))) return fail('The command parameters must be an object');
      const p = deepFreeze(cloneJson(params === undefined || params === null ? {} : params));
      const ctx = Object.freeze({ selection, activeLayer, prefs: currentPrefs });
      let result;
      let next;
      try {
        next = produce(current, (draft) => {
          result = cmd.run(draft, p, ctx);
        });
      } catch (e) {
        if (e instanceof CommandError) return fail(e.message);
        return fail(`${cmd.label} failed: ${e && e.message ? e.message : String(e)}`, true);
      }
      const res = result && typeof result === 'object' ? result : {};
      const changed = next !== current && !jsonEqual(next, current);
      if (changed) shareIndex(current, next); // most edits leave every item where it was: the new document reuses the index
      const after = changed ? next : current;
      const nextSelection = cleanSelection(after, res.selection !== undefined ? res.selection : selection);
      const nextActive = settleActive(after, res.activeLayer !== undefined ? res.activeLayer : activeLayer);
      const selectionChanged = !jsonEqual(nextSelection, selection);
      if (changed) {
        let label = cmd.label;
        if (cmd.describe) {
          try {
            label = cmd.describe(p, ctx) || cmd.label;
          } catch {
            label = cmd.label;
          }
        }
        history.push({
          label,
          before: current,
          after: next,
          selBefore: selection,
          selAfter: nextSelection,
          activeBefore: activeLayer,
          activeAfter: nextActive,
          entry: deepFreeze({ id, params: p, ctx: { selection, activeLayer, prefs: currentPrefs } }),
        });
        current = next;
      }
      selection = nextSelection;
      activeLayer = nextActive;
      if (changed) emit('change', { kind: 'execute', id, label: history.nextUndo().label });
      if (selectionChanged) emit('selection', { selection });
      return { ok: true, selection, changed };
    },

    /** Undoes the last step (document, selection and active layer go back). Returns false when there is nothing to undo. */
    undo() {
      const step = history.undo();
      if (!step) return false;
      current = step.before;
      const nextSelection = cleanSelection(current, step.selBefore);
      const selectionChanged = !jsonEqual(nextSelection, selection);
      selection = nextSelection;
      activeLayer = settleActive(current, step.activeBefore);
      emit('change', { kind: 'undo', id: step.entry.id, label: step.label });
      if (selectionChanged) emit('selection', { selection });
      return true;
    },

    /** Redoes the step that was undone. Returns false when there is nothing to redo. */
    redo() {
      const step = history.redo();
      if (!step) return false;
      current = step.after;
      const nextSelection = cleanSelection(current, step.selAfter);
      const selectionChanged = !jsonEqual(nextSelection, selection);
      selection = nextSelection;
      activeLayer = settleActive(current, step.activeAfter);
      emit('change', { kind: 'redo', id: step.entry.id, label: step.label });
      if (selectionChanged) emit('selection', { selection });
      return true;
    },

    /**
     * Remembers "now" in the history: an opaque marker for stepsSince() and rollbackTo(). Making one is free and changes nothing;
     * it holds the step done last, so it stays valid while later steps are added and the history is undone no further than this.
     */
    historyMark() {
      return history.mark();
    },

    /**
     * The number of steps done since the marker that are still in effect (0 = none, the document is as it was), or -1 when the
     * marker can no longer be reached: it did not come from this session, an undo went back past it, or its steps fell off the
     * far end of the history.
     */
    stepsSince(mark) {
      return history.since(mark);
    },

    /**
     * Puts the session back to the marker and forgets what came after: the document, the selection and the active layer are
     * what they were, the steps since are dropped (not undone: there is no redo of them, nor of anything that was undone
     * before), and `dirty` is what it was at the marker (a drawing saved at the marker is clean again). One 'change' event
     * ({ kind: 'rollback', id, label } of the oldest dropped step) and a 'selection' event when the selection moved.
     * Returns true when the marker was reached (also when nothing had been done since); false, changing nothing, when it
     * cannot be (see stepsSince).
     */
    rollbackTo(mark) {
      const dropped = history.rollback(mark);
      if (dropped === null) return false;
      if (!dropped.length) return true;
      const first = dropped[dropped.length - 1]; // the oldest dropped step: its "before" is the state at the marker
      current = first.before;
      const nextSelection = cleanSelection(current, first.selBefore);
      const selectionChanged = !jsonEqual(nextSelection, selection);
      selection = nextSelection;
      activeLayer = settleActive(current, first.activeBefore);
      emit('change', { kind: 'rollback', id: first.entry.id, label: first.label });
      if (selectionChanged) emit('selection', { selection });
      return true;
    },

    canUndo: () => history.canUndo(),
    canRedo: () => history.canRedo(),
    /** The text of the step undo would undo ("Move"), or null. */
    undoLabel: () => (history.nextUndo() ? history.nextUndo().label : null),
    /** The text of the step redo would redo, or null. */
    redoLabel: () => (history.nextRedo() ? history.nextRedo().label : null),

    /**
     * Sets the selection (not an undo step). Ids that are not in the document and anchors that do not exist are dropped.
     * Returns the selection now in force.
     */
    setSelection(sel) {
      const next = cleanSelection(current, sel);
      if (!jsonEqual(next, selection)) {
        selection = next;
        emit('selection', { selection });
      }
      return selection;
    },

    /** Makes a layer the active one (not an undo step). Returns false, changing nothing, when there is no such layer. */
    setActiveLayer(id) {
      if (!hasLayer(current, id)) return false;
      activeLayer = id;
      return true;
    },

    /** Changes some preferences (bad values are ignored); returns the preferences now in force. */
    setPrefs(patch) {
      currentPrefs = deepFreeze(mergePrefs(currentPrefs, patch));
      return currentPrefs;
    },

    /** Marks the current state as saved: `dirty` is false until the document moves away from it. */
    markSaved() {
      history.markSaved();
    },

    /**
     * Listens for 'change' (the document changed: { kind: 'execute' | 'undo' | 'redo' | 'rollback', id, label }) or 'selection'
     * ({ selection }). Returns the function that stops listening. A listener that throws is ignored.
     */
    on(type, cb) {
      if (!listeners[type]) throw new Error(`Unknown event "${String(type)}" (use change or selection)`);
      if (typeof cb !== 'function') throw new Error('The listener must be a function');
      listeners[type].add(cb);
      return () => {
        listeners[type].delete(cb);
      };
    },
  };
  return session;
}

/**
 * Runs a journal (from session.journal) on a starting document in a new session and returns that session. Each entry is
 * run in the context it was recorded in (selection, active layer, preferences), so the result is the same document.
 * Throws Error when an entry fails.
 */
export function replayJournal(doc, journal, prefs) {
  const s = createSession({ doc, prefs });
  for (const e of journal) {
    if (e.ctx) {
      s.setPrefs(e.ctx.prefs);
      s.setSelection(e.ctx.selection);
      s.setActiveLayer(e.ctx.activeLayer);
    }
    const r = s.execute(e.id, e.params);
    if (!r.ok) throw new Error(`Replaying ${e.id} failed: ${r.error}`);
  }
  return s;
}
