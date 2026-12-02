/**
 * The app object: what every catalog entry, tool and panel is handed. It holds the session (the document and its history), the
 * view, the active tool, the few UI switches (Outline view, rulers), and the small services (toasts, running commands).
 * Nothing here draws; the stage draws what the app says.
 *
 * Events (app.on(type, cb) -> unsubscribe):
 *   'session'    a new session replaced the old one (New, Open)           'change'    the document changed (execute / undo / redo)
 *   'selection'  the selection changed                                    'view'      the view moved or zoomed
 *   'tool'       another tool is active                                   'prefs'     preferences changed
 *   'ui'         a switch changed (Outline, rulers, panels)               'hover'     the item under the pointer changed
 *   'preview'    a drag preview changed                                   'pointer'   the pointer moved over the drawing
 *   'hint'       the status bar words changed                             'title'     the window title or dirty state may have changed
 *   'recent'     the recent files list changed
 * Anything that wants the canvas redrawn only has to emit one of these (the stage redraws on every one of them).
 */
import { createSession, EMPTY_SELECTION } from '../core/engine.js';
import { getCommand } from '../core/commands/registry.js';
import { createDoc, topLevelIds } from '../core/doc/model.js';
import { findById, boundsOf } from './docindex.js';
import { View } from './view.js';
import { toast as showToast } from './dom.js';
import { listTools, instantiateTool, getToolDef } from './tools/registry.js';
import { repeatOf } from './transform.js';

export const APP_NAME = 'AlmostVector';

export class App {
  constructor({ host, embedded = false, onTitle = null, doc, prefs } = {}) {
    this.host = host;
    this.embedded = embedded;
    this.onTitle = onTitle;
    this.listeners = new Map();
    this.view = new View({ onChange: () => this.emit('view') });
    this.file = { name: 'Untitled', path: null }; // the drawing's name and where it was saved (the .jdv holds neither)
    this.extraDirty = false; // a recovered or imported drawing is unsaved even though no command ran
    this.outline = false; // Outline view (Ctrl+Y)
    this.rulers = true;
    this.hoverId = null;
    this.preview = null; // { replace: Map id -> item, extra: [{ item, layer }], hide: Set } while a drag is in progress
    this.pointer = null; // { doc: [x, y], screen: [x, y] } over the drawing, else null
    this.hint = '';
    this.spaceDown = false;
    this.alignTo = 'selection'; // Align panel: 'selection' | 'artboard' | 'key'
    this.alignKey = null; // the key object's id
    this.clipboard = null; // in-memory copy of items (see clipboard.js)
    this.recent = [];
    this.lastDir = ''; // the folder the last Open / Save As used (kept in the preferences for the host's file dialogs)
    this.memo = {}; // what the dialogs and tools remember between runs (corner radius, export choices ...), saved next to the preferences
    this.stage = null; // set by the workspace
    this.readers = new Map(); // file extension ('jdv') -> async (bytes, { name, path }) => { doc, warnings }; Open and drops use it (files.js adds jdv; part B adds svg and dxf)
    this.files = null; // set by the workspace: new / open / save (files.js)
    this.lastTransform = null; // { id, params } of the last move or transform that changed something: Object > Transform > Transform Again (src/app/transform.js)
    this.refPoint = 'c'; // Properties panel: the point X, Y, W, H, Rotate work about ('tl' 't' 'tr' 'l' 'c' 'r' 'bl' 'b' 'br')
    this.panelState = {}; // { [panelId]: { open, shown } } what the right column remembers
    this.persist = null; // set by the workspace: saves preferences and panel state
    this.session = null;
    this.setSession(createSession({ doc: doc || createDoc(), prefs }));
    this.toolInstances = new Map();
    this.tool = null;
    this.previousToolId = null;
  }

  // ───────────────────────────── events ─────────────────────────────

  on(type, cb) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(cb);
    return () => this.listeners.get(type)?.delete(cb);
  }

  emit(type, payload) {
    for (const cb of [...(this.listeners.get(type) || [])]) {
      try {
        cb(payload);
      } catch (err) {
        console.error(err); // one broken listener never stops the others
      }
    }
  }

  // ───────────────────────────── the session ─────────────────────────────

  /** Replaces the session (New, Open). The old one's listeners are dropped. */
  setSession(session) {
    // whatever the tool has under way (a Pen path with its lone point, a shape or transform drag, Shape Builder, Measure) is wound up
    // in the drawing it belongs to, BEFORE the swap (the same two calls as putting the tool away); it starts again on the new drawing below
    const was = this.tool;
    if (was) {
      was.cancel?.();
      was.deactivate?.();
    }
    this.unsub?.forEach((u) => u());
    this.session = session;
    this.unsub = [
      session.on('change', (info) => { this.emit('change', info); this.emit('title'); }),
      session.on('selection', (info) => this.emit('selection', info)),
    ];
    this.hoverId = null;
    this.preview = null;
    this.alignKey = null;
    this.lastTransform = null; // Transform Again repeats a step of the drawing that was open: a new or opened drawing has none yet
    was?.activate?.();
    this.emit('session');
    this.emit('change', { kind: 'session' });
    this.emit('selection', { selection: session.selection });
    this.emit('title');
  }

  get doc() {
    return this.session.doc;
  }
  get selection() {
    return this.session.selection;
  }
  get prefs() {
    return this.session.prefs;
  }

  /** Changes preferences (units, nudge ...) in force now and tells whoever shows them. `persist` is set by the workspace. */
  setPrefs(patch) {
    const now = this.session.setPrefs(patch);
    this.emit('prefs', now);
    this.persist?.();
    return now;
  }

  /** A choice a dialog or tool remembers between runs: the saved object over `fallback` (so a field added later has its default). A copy all the way down: writing to it changes nothing that is remembered. */
  recall(key, fallback = {}) {
    const v = this.memo[key];
    return v && typeof v === 'object' && !Array.isArray(v) ? { ...fallback, ...JSON.parse(JSON.stringify(v)) } : { ...fallback };
  }

  /** Remembers a plain object under `key` (written with the preferences). */
  remember(key, value) {
    this.memo[key] = JSON.parse(JSON.stringify(value));
    this.persist?.();
  }

  /** Remembers the folder of the last file opened or saved (an absolute folder name) and has it written with the preferences. */
  setLastDir(dir) {
    if (typeof dir !== 'string' || !dir || dir === this.lastDir) return;
    this.lastDir = dir;
    this.persist?.();
  }

  isDirty() {
    return !!(this.session.dirty || this.extraDirty);
  }

  /** The window title: "• name - AlmostVector" while unsaved (JD PDF's way). */
  title() {
    return `${this.isDirty() ? '• ' : ''}${this.file.name} - ${APP_NAME}`;
  }

  /** The artboard the numbers are counted from (the first one: 0.1 has one). With a ruler origin set, guides.js makes this the artboard moved to that origin. */
  activeArtboard() {
    return this.doc.artboards[0];
  }

  /** The artboard itself, wherever the ruler origin is: use this for what is placed on the sheet (Place, paste in place, Document Setup). */
  baseArtboard() {
    return this.doc.artboards[0];
  }

  // ───────────────────────────── commands ─────────────────────────────

  /** Runs a command; a refusal shows its reason as an error message (unless quiet). Resolves like session.execute. */
  run(id, params = {}, { quiet = false } = {}) {
    const r = this.session.execute(id, params);
    if (!r.ok && !quiet) this.toast(r.error, 'error');
    if (r.ok && r.changed) this.lastTransform = repeatOf(id, params) || this.lastTransform; // Object > Transform > Transform Again
    return r;
  }

  /** Can this command do something right now? (menus grey out what cannot) */
  can(id, params) {
    const def = getCommand(id);
    if (!def) return false;
    if (!def.enabled) return true;
    try {
      return !!def.enabled(this.doc, this.selection, params);
    } catch {
      return false;
    }
  }

  toast(text, kind = '') {
    return showToast(text, kind);
  }

  // ───────────────────────────── selection helpers ─────────────────────────────

  /** The selected top-level items, in picking order: [{ item, layer, parent }]. */
  selectedItems() {
    const out = [];
    for (const id of this.selection.items) {
      const f = findById(this.doc, id);
      if (f) out.push(f);
    }
    return out;
  }

  /** The ids the selection works on (groups count as one, nothing inside a selected group). */
  selectedIds() {
    return topLevelIds(this.doc, this.selection.items);
  }

  /** The box around the selected items (geometry, no stroke): [minx, miny, maxx, maxy] or null. */
  selectionBounds(ids = this.selectedIds()) {
    let b = null;
    for (const id of ids) {
      const f = findById(this.doc, id);
      const ib = f && boundsOf(f.item);
      if (!ib) continue;
      b = b ? [Math.min(b[0], ib[0]), Math.min(b[1], ib[1]), Math.max(b[2], ib[2]), Math.max(b[3], ib[3])] : [...ib];
    }
    return b;
  }

  select(ids) {
    return this.session.setSelection({ items: [...ids], anchors: {} });
  }
  deselect() {
    return this.session.setSelection(EMPTY_SELECTION);
  }

  // ───────────────────────────── tools ─────────────────────────────

  /** Makes the tool with this id the active one (the strip, the key letters and the menus use it). */
  setTool(id) {
    const def = getToolDef(id);
    if (!def || this.tool?.id === id) return !!def;
    let inst = this.toolInstances.get(id);
    if (!inst) {
      inst = instantiateTool(def, this);
      this.toolInstances.set(id, inst);
    }
    if (this.tool) {
      this.tool.cancel?.();
      this.tool.deactivate?.();
      this.previousToolId = this.tool.id;
    }
    this.tool = inst;
    this.hoverId = null;
    this.preview = null;
    inst.activate?.();
    this.setHint(typeof inst.hint === 'function' ? inst.hint() : inst.hint || '');
    this.emit('tool', inst);
    return true;
  }

  toolList() {
    return listTools();
  }

  setHint(text) {
    this.hint = text || '';
    this.emit('hint');
  }

  // ───────────────────────────── transient state (hover, drag preview, pointer) ─────────────────────────────

  setHover(id) {
    if (id === this.hoverId) return;
    this.hoverId = id;
    this.emit('hover');
  }

  setPreview(preview) {
    this.preview = preview;
    this.emit('preview');
  }

  setPointer(p) {
    this.pointer = p;
    this.emit('pointer');
  }

  /** Align panel: what to align to ('selection' | 'artboard' | 'key'); leaving Key Object forgets the key. */
  setAlignTo(to) {
    this.alignTo = to;
    if (to !== 'key') this.alignKey = null;
    this.emit('ui');
  }

  undo() {
    this.tool?.cancel?.();
    return this.session.undo();
  }

  redo() {
    this.tool?.cancel?.();
    return this.session.redo();
  }

  /** Zooms and slides so the artboard fills the window. */
  fitArtboard() {
    this.stage?.fitArtboard();
  }

  /** Zooms and slides so every artboard and every object that is drawn is in the window (View > Fit All in Window). */
  fitAll() {
    this.stage?.fitAll();
  }

  /** Asks the stage to redraw on the next frame (tools call it when they changed something only they draw). */
  requestRender() {
    this.stage?.requestRender();
  }

  setOutline(on) {
    this.outline = !!on;
    this.emit('ui');
  }

  setRulers(on) {
    this.rulers = !!on;
    this.emit('ui');
    this.persist?.();
  }

  /** What the right column remembers about a panel: { open (not collapsed), shown (Window menu) }. */
  panelInfo(id) {
    return (this.panelState[id] ||= { open: true, shown: true });
  }

  setPanel(id, patch) {
    Object.assign(this.panelInfo(id), patch);
    this.emit('ui');
    this.persist?.();
  }

  /** The workspace is going away. The active tool stops what it started (a drag, a timer) the way it does when another tool is picked. */
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    try {
      this.tool?.cancel?.();
      this.tool?.deactivate?.();
    } catch (err) {
      console.error(err); // a tool that fails here never keeps the rest of the window from coming down
    }
    this.unsub?.forEach((u) => u());
    this.listeners.clear();
  }
}
