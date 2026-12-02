/**
 * The AlmostVector workspace: builds the window (menu bar, tool strip, drawing area with rulers, panel column, status bar), wires the
 * parts to one app object (app.js) and hands back the small API src/index.js documents.
 *
 *   .jdv-root
 *     .jdv-top      menu bar (menubar.js, built from the catalog)
 *     .jdv-strip    tool strip (strip.js, one button per registered tool)
 *     .jdv-canvas   rulers + drawing (stage.js)
 *     .jdv-right    panels (panels/*.js, one frame per registered panel)
 *     .jdv-status   pointer position, selection, tool hint, zoom (statusbar.js)
 *
 * The menus, the keyboard shortcuts and Help > Keyboard Shortcuts all come from the catalog (catalog/*.js); the tools from the
 * tool registry (tools/index.js); the panels from the panel registry (panels/index.js). This file only wires them, so part B adds
 * a menu entry, a tool or a panel by adding a file and one import line there, without touching this one.
 *
 * mountWorkspace(root, { host, embedded, onTitle }) -> Promise of
 *   { workspace, openPath, openBytes, isDirty, dirtyName, save, run, destroy, session, view, app }
 * (`session`, `view` and `app` are getters: the session is replaced whenever another drawing is opened).
 */
import { createDoc } from '../core/doc/model.js';
import { App } from './app.js';
import { h, setUiRoot, closeMenus, dialogOpen, setFieldSteps } from './dom.js';
import { keyName, isTypingTarget, normShortcut } from './keys.js';
import { buildCatalog, isEnabled } from './catalog/index.js';
import { createStage } from './stage.js';
import { createFiles } from './files.js';
import { noStop, errorText } from './format.js';
import { createAutosave } from './autosave.js';
import { createClipboard } from './clipboard.js';
import { createMenubar } from './menubar.js';
import { createStrip } from './strip.js';
import { createDocTabs } from './doctabs.js';
import { createStatusbar } from './statusbar.js';
import { loadSettings, createSettingsSaver } from './prefs.js';
import { createPanelColumn } from './panels/index.js';
import { listTools } from './tools/index.js';
import { getToolDef, instantiateTool } from './tools/registry.js';
import { createHelp } from './helpshow.js';

/** Keys that work while a field has the keyboard (everything else stays with the field). */
const KEYS_IN_FIELDS = new Set(['ctrl+s', 'ctrl+shift+s', 'ctrl+o', 'ctrl+n', 'ctrl+w', 'ctrl+pagedown', 'ctrl+pageup', 'ctrl+,']);
/** Undo and Redo also work in a number field the user has not typed in (after Tab, say): there is no typing to undo, only the drawing.
 *  Ctrl+Y is not one of them: it is Outline view's key in this program, a view setting, not part of the drawing's history. */
const KEYS_IN_UNTOUCHED_FIELDS = new Set(['ctrl+z', 'ctrl+shift+z']);
/** Entries that go on while the key is held down. */
const KEYS_THAT_REPEAT = new Set(['edit.undo', 'edit.redo', 'view.zoomIn', 'view.zoomOut']);

const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');

export async function mountWorkspace(root, { host = null, embedded = false, onTitle = null } = {}) {
  const settings = await loadSettings(host);
  const app = new App({ host, embedded, onTitle, doc: createDoc({ w: 11, h: 8.5 }), prefs: settings.prefs });
  app.rulers = settings.ui.rulers;
  app.panelState = settings.ui.panels;
  app.lastDir = settings.lastDir;
  app.memo = settings.memo;
  app.catalog = buildCatalog();
  setFieldSteps({ length: () => app.prefs.nudge }); // Up / Down in a length field steps by the nudge distance (PROP-06)
  app.clip = createClipboard(app);
  app.files = createFiles(app);
  app.autosave = createAutosave(app);
  const saver = createSettingsSaver(app);
  if (settings.migrated) app.persist?.(); // settings from before prefs version 2 are written again, with the version (prefs.js)

  // ───────────────────────────── the window ─────────────────────────────

  const el = h('div.jdv-root');
  const top = h('div.jdv-top');
  const docTabs = h('div.jdv-doctabs');
  const strip = h('div.jdv-strip', { role: 'toolbar', 'aria-label': 'Tools', 'aria-orientation': 'vertical' });
  const canvas = h('div.jdv-canvas');
  const right = h('div.jdv-right');
  const status = h('div.jdv-status');
  el.append(top, docTabs, strip, canvas, right, status);
  root.appendChild(el);
  setUiRoot(el);

  /** What choosing a menu entry (or pressing its key) does: nothing when it cannot act now; a failure becomes an error message. */
  async function runEntry(entry) {
    if (!isEnabled(entry, app)) return;
    // Undo and Redo while a tool has the mouse button down (a drag, the Pen dragging a handle out) would take back a step that is not
    // the gesture's: they wait until the button is up (the gesture is still a preview, there is nothing of it to undo)
    if ((entry.id === 'edit.undo' || entry.id === 'edit.redo') && app.stage?.gestureActive) return;
    help.note(entry.id);
    try {
      await entry.run(app);
    } catch (err) {
      console.error(err);
      app.toast(noStop(errorText(err)), 'error');
    }
  }

  app.stage = createStage(app, canvas);
  const menubar = createMenubar(app, top, runEntry);
  const tabs = createDocTabs(app, docTabs);
  const tools = createStrip(app, strip);
  const panels = createPanelColumn(app, right);
  const statusbar = createStatusbar(app, status);
  const help = createHelp({ app, root: el, runEntry: (entry) => runEntry(entry) });
  app.setTool('select');
  app.files.refreshRecent();

  // ───────────────────────────── the keyboard ─────────────────────────────

  // Ctrl+Space is the Zoom tool for as long as the keys are held (Ctrl+Alt+Space zooms out: the Zoom tool turns round under Alt), whatever
  // tool is active; the tool is back when Space or Ctrl is let go. The tool that was active is not told anything (a Pen path stays open).
  let tempZoom = null; // { prev, inst }: the tool that is active again afterwards, and the Zoom tool's instance
  function startTempZoom(e) {
    if (tempZoom || app.stage.gestureActive) return; // a gesture of the tool is in progress (the mouse button is down): not now
    if (app.tool?.id === 'zoom') return; // it is the Zoom tool already
    const def = getToolDef('zoom');
    if (!def) return;
    let inst = app.toolInstances.get('zoom');
    if (!inst) {
      inst = instantiateTool(def, app);
      app.toolInstances.set('zoom', inst);
    }
    tempZoom = { prev: app.tool, inst };
    app.tool = inst;
    inst.activate?.();
    inst.setOut?.(!!e.altKey);
    app.setHint(typeof inst.hint === 'function' ? inst.hint() : inst.hint || '');
    app.emit('tool', inst);
  }
  function endTempZoom() {
    const t = tempZoom;
    if (!t) return;
    tempZoom = null;
    t.inst.cancel?.();
    t.inst.deactivate?.();
    if (app.tool === t.inst) {
      app.tool = t.prev;
      const prev = t.prev;
      app.setHint(typeof prev?.hint === 'function' ? prev.hint() : prev?.hint || '');
      prev?.showHint?.(); // the Pen says what its pointer is over
      app.emit('tool', prev);
    } else {
      t.prev?.cancel?.(); // another tool was picked meanwhile: the one that was left is put away the way a tool change does
      t.prev?.deactivate?.();
    }
  }

  let spaceKeyDown = false; // Space is held and this handler took it
  let spaceToTool = false; // ... and the active tool took it (onSpace returned true): no pan
  const toolKeys = new Map();
  for (const def of listTools()) if (def.key) toolKeys.set(normShortcut(def.key), def);

  function onKeyDown(e) {
    if (e.defaultPrevented || !el.isConnected || dialogOpen()) return;
    if (menubar.handleKey(e)) return; // Alt+letter, F10 and the keys on the menu bar (menubar.js)
    const name = keyName(e);
    if (!name) {
      // a modifier on its own is no shortcut, but a tool may change with it (the Zoom tool's magnifier gets its minus under Alt)
      if (!e.repeat && !isTypingTarget(e.target)) app.tool?.onKeyDown?.(e);
      return;
    }
    if (tempZoom && name !== 'ctrl+space' && name !== 'ctrl+alt+space') {
      // Ctrl+Space is held: the Zoom tool has the keyboard (Escape drops a box), no tool letter or shortcut acts meanwhile
      e.preventDefault();
      if (name === 'escape') app.tool?.onKeyDown?.(e);
      return;
    }
    if (isTypingTarget(e.target)) {
      // a field has the keyboard: only the file keys reach the program (and Undo / Redo for a number field nobody has typed in)
      const t = e.target;
      const untouched = t?.dataset?.shown !== undefined && t.value === t.dataset.shown;
      const entry = KEYS_IN_FIELDS.has(name) || (untouched && KEYS_IN_UNTOUCHED_FIELDS.has(name)) ? app.catalog.keys.get(name) : null;
      if (entry) {
        e.preventDefault();
        closeMenus();
        runEntry(entry);
      }
      return;
    }
    if (name === 'ctrl+space' || name === 'ctrl+alt+space') {
      e.preventDefault(); // the focused control is not pressed
      if (!e.repeat) startTempZoom(e);
      return;
    }
    if (name === 'space') {
      // Space is the Hand from any tool, whatever has the focus (a Layers eye, an Align button, a tool button): only a text field, a list
      // or an open dialog keeps it (they returned above). A tool in the middle of a gesture may take it first (the Pen, a shape tool
      // placing its shape: Space moves what is being placed). The control that has the focus is not pressed: keydown and keyup are cancelled.
      e.preventDefault();
      if (e.repeat) return;
      spaceKeyDown = true;
      if (app.tool?.onSpace?.(true, e) === true) spaceToTool = true;
      else app.stage.setSpace(true);
      return;
    }
    if (e.target?.matches?.('input[type=range]') && /^(Arrow|Home$|End$|Page)/.test(e.key)) return; // the slider moves
    // Enter on a focused button or link presses it: it is not the catalog's Enter (Move...) or a tool's Enter (the Pen ends its path)
    if (name === 'enter' && e.target?.closest?.('button, a[href], [role=button]')) return;
    if (app.tool?.onKeyDown?.(e)) {
      e.preventDefault();
      closeMenus(); // a key that did something closes an open menu, the same as a catalog shortcut or a tool letter does
      return;
    }
    const entry = app.catalog.keys.get(name);
    if (entry) {
      e.preventDefault();
      if (e.repeat && !KEYS_THAT_REPEAT.has(entry.id)) return;
      closeMenus();
      runEntry(entry);
      return;
    }
    const def = toolKeys.get(name);
    if (def && !e.repeat) {
      e.preventDefault();
      closeMenus();
      app.setTool(def.id);
    }
  }
  function endSpace(e) {
    if (!spaceKeyDown) return false;
    spaceKeyDown = false;
    if (spaceToTool) {
      spaceToTool = false;
      app.tool?.onSpace?.(false, e); // the tool had it: no pan was started, none is ended
    } else app.stage.setSpace(false);
    return true;
  }
  function onKeyUp(e) {
    if (tempZoom && (e.key === ' ' || e.key === 'Control' || e.key === 'Meta')) {
      endTempZoom();
      if (e.key === ' ') e.preventDefault();
      return;
    }
    if (e.key === ' ' && endSpace(e)) e.preventDefault(); // the button that has the focus must not be pressed by this Space
    else if (e.key === 'Alt' && app.stage.takeAltWheeled()) e.preventDefault(); // Alt was used with the wheel: it must not open the menu bar
    app.tool?.onKeyUp?.(e);
  }
  const onBlur = (e) => { endSpace(e); app.stage.setSpace(false); endTempZoom(); };
  // double-clicking a tool's button: the Hand fits the artboard, the Zoom goes to 100 % (a tool says so with onToolDoubleClick(app))
  const onStripDblClick = (e) => {
    const id = e.target?.closest?.('[data-tool]')?.dataset?.tool;
    getToolDef(id)?.onToolDoubleClick?.(app);
  };
  strip.addEventListener('dblclick', onStripDblClick);
  // the browser's own menu (Back, Reload, Inspect ...) never shows in the program window, not on the ruler corner or between the tool buttons
  // either; a text field keeps the one it has (Cut, Copy, Paste). The drawing, the rulers, the strip buttons and the Layers rows make their own.
  const onContextMenu = (e) => {
    if (!isTypingTarget(e.target)) e.preventDefault();
  };
  el.addEventListener('contextmenu', onContextMenu);
  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);

  // ───────────────────────────── dropping files on the window ─────────────────────────────

  const onDragOver = (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    el.classList.add('drop');
  };
  const onDragLeave = (e) => {
    if (!e.relatedTarget || !el.contains(e.relatedTarget)) el.classList.remove('drop');
  };
  const onDrop = async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    el.classList.remove('drop');
    for (const file of [...(e.dataTransfer.files || [])]) { // every dropped file opens in a tab of its own
      try {
        const path = host?.pathForFile?.(file) ?? file.path ?? null;
        if (path && app.drawings.findByPath(path)) {
          await app.files.openPath(path); // already open: its tab comes up, nothing is read
          continue;
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        await app.files.openBytes(bytes, { name: file.name, path });
      } catch (err) {
        app.toast(`Could not open ${file.name}: ${noStop(errorText(err))}`, 'error');
      }
    }
  };
  el.addEventListener('dragover', onDragOver);
  el.addEventListener('dragleave', onDragLeave);
  el.addEventListener('drop', onDrop);

  // ───────────────────────────── the window title ─────────────────────────────

  let shownTitle = null;
  let shownDirty = null;
  const quietly = (p) => {
    if (p && typeof p.catch === 'function') p.catch(() => {});
  };
  function refreshTitle() {
    const title = app.title();
    const dirty = app.drawings.isDirty();
    if (title !== shownTitle) {
      shownTitle = title;
      try {
        onTitle?.(title);
      } catch (err) {
        console.error(err);
      }
      if (!embedded) quietly(host?.setTitle?.(title));
    }
    if (dirty !== shownDirty) {
      shownDirty = dirty;
      if (!embedded) quietly(host?.setDirty?.(dirty));
    }
  }
  const offTitle = app.on('title', refreshTitle);
  refreshTitle();

  // the question about a copy saved before the program stopped (after the window is up, not part of mounting)
  const recoveryTimer = setTimeout(() => {
    app.autosave.offerRecovery().catch((err) => console.error(err));
  }, 0);

  // ───────────────────────────── what the hub / main.js get ─────────────────────────────

  let destroyed = false;
  return {
    workspace: { element: el, host, embedded, app },
    get session() {
      return app.session;
    },
    get view() {
      return app.view;
    },
    get app() {
      return app;
    },
    openPath: (p) => app.files.openPath(p),
    openBytes: (bytes, info) => app.files.openBytes(bytes, info),
    /** Any drawing has unsaved changes. */
    isDirty: () => app.drawings.isDirty(),
    /** The one unsaved drawing's name, or "3 drawings"; the active drawing's name when all are saved. */
    dirtyName: () => app.drawings.dirtyLabel() || app.file.name,
    /** The names of the drawings with unsaved changes, in tab order. */
    dirtyNames: () => app.drawings.dirtyNames(),
    /** Saves every unsaved drawing (Save As for an untitled one); false when one was cancelled or failed. Same as save(). */
    save: () => app.drawings.saveAll(),
    saveAll: () => app.drawings.saveAll(),
    /** The open drawings, in tab order: [{ id, name, path, dirty, active }]. */
    drawings: () => app.drawings.rows().map(({ id, name, path, dirty, active }) => ({ id, name, path, dirty, active })),
    /** The hub's Ctrl+K and Help questions (src/app/helpshow.js): { kind: 'list' | 'run' | 'help-context' | 'help-show', id }. */
    paletteRequest: (req) => help.paletteRequest(req),
    /** Picks a tool by id (the palette's `tool.<id>` rows use it). */
    setTool: (id) => app.setTool(id),
    /** Runs a catalog entry by id through the menu's own path (the palette's rows use it): resolves when it is done. */
    runEntry: (id) => {
      const e = app.catalog.entries.get(id);
      return e ? runEntry(e) : Promise.resolve();
    },
    /** The hub asks for a recovery copy now, or for none (the drawing was closed with Don't Save). */
    recovery: (kind) => (kind === 'now' ? app.autosave.writeNow() : kind === 'discard' ? app.autosave.clear() : Promise.resolve(false)),
    /** The same boundary the menus use, without the error message on screen: { ok: true, ... } | { ok: false, error }. */
    run: (id, params) => app.run(id, params, { quiet: true }),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearTimeout(recoveryTimer);
      saver.flush(); // what was asked to be saved still gets written
      strip.removeEventListener('dblclick', onStripDblClick);
      el.removeEventListener('contextmenu', onContextMenu);
      setFieldSteps(null);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      endTempZoom();
      el.removeEventListener('dragover', onDragOver);
      el.removeEventListener('dragleave', onDragLeave);
      el.removeEventListener('drop', onDrop);
      offTitle();
      closeMenus();
      app.destroy(); // first: the active tool is told (cancel, deactivate) while the window is whole, and no event reaches the parts that come down below
      help.destroy();
      app.autosave.destroy();
      tabs.destroy();
      statusbar.destroy();
      panels.destroy();
      tools.destroy();
      menubar.destroy();
      app.stage.destroy();
      setUiRoot(null);
      el.remove();
    },
  };
}
